import cockpit from 'cockpit';
import { parseConfig, serializeConfig, type Config, type Form } from './config';

const path = '/etc/default/adsbcot';
const unit = 'adsbcot.service';
const options = { superuser: 'try', err: 'message' } as const;

export function errorMessage(error: unknown): string {
    if (typeof error === 'string' && error.trim()) return error;
    if (error && typeof error === 'object') {
        if ('problem' in error && error.problem === 'change-conflict')
            return 'Configuration changed on disk. Reload before saving.';
        if ('message' in error && typeof error.message === 'string' && error.message.trim()) return error.message;
        if ('problem' in error && typeof error.problem === 'string') return error.problem;
        if ('exit_status' in error && typeof error.exit_status === 'number') return `Exit status ${error.exit_status}`;
    }
    return 'Unknown Cockpit error';
}

export type Snapshot = { config: Config; tag: string };

// Cockpit watch supplies the initial read and the version tag together.
export function watchConfig(onRead: (snapshot: Snapshot) => void, onError: (message: string) => void) {
    try {
        const file = cockpit.file(path, { superuser: 'try' });
        const watch = file.watch((data, tag, error) => {
            try {
                if (error) throw error;
                if (!tag || (data === null && tag !== '-')) throw new Error('Missing file data or version.');
                onRead({ config: parseConfig(data ?? ''), tag });
            } catch (err) {
                onError(errorMessage(err));
            }
        });
        return () => watch.remove();
    } catch (err) {
        onError(errorMessage(err));
    }
}

export async function saveConfig(snapshot: Snapshot, form: Form): Promise<Snapshot> {
    const content = serializeConfig(snapshot.config, form);
    const config = parseConfig(content);
    const tag = await cockpit.file(path, { superuser: 'try' }).replace(content, snapshot.tag);
    return { config, tag };
}

export type Action = 'start' | 'stop' | 'restart' | 'enable' | 'disable';

export async function controlService(action: Action) {
    try {
        await cockpit.spawn(['systemctl', action, unit], options);
    } catch (err) {
        if (err && typeof err === 'object' && 'exit_status' in err && err.exit_status === 4)
            throw new Error('adsbcot.service was not found. Check the ADSBCOT installation.');
        throw err;
    }
}

export async function serviceState() {
    const properties = 'LoadState,ActiveState,SubState,UnitFileState,Description,Documentation';
    const output = await cockpit.spawn(['systemctl', 'show', unit, '--property=' + properties, '--no-pager'], options);
    const fields = new Map<string, string>();
    for (const line of output.split('\n')) {
        const index = line.indexOf('=');
        if (index > 0) fields.set(line.slice(0, index), line.slice(index + 1).trim());
    }
    const load = fields.get('LoadState');
    if (load === 'not-found') throw new Error('adsbcot.service is not installed.');
    if (load !== 'loaded') throw new Error(`Cannot load adsbcot.service: ${load || 'missing LoadState'}.`);
    const active = fields.get('ActiveState');
    const sub = fields.get('SubState');
    const enabled = fields.get('UnitFileState');
    if (!active || !sub || !enabled) throw new Error('Incomplete service status from systemd.');
    const transitioning = ['activating', 'deactivating', 'reloading', 'refreshing', 'maintenance'].includes(active);
    if (!transitioning && !['active', 'inactive', 'failed'].includes(active))
        throw new Error('Unknown systemd service state: ' + active);
    const docs = fields.get('Documentation')?.split(/\s+/)
            .find(url => /^https?:\/\//.test(url));
    return {
        active,
        sub,
        enabled,
        load,
        description: fields.get('Description') || unit,
        docs: docs || 'https://github.com/snstac/adsbcot',
        transitioning,
    };
}

export async function statusOutput() {
    // Cockpit rejects on exit 3 even though systemctl printed useful inactive/failed diagnostics.
    let output = '';
    const proc = cockpit.spawn(['systemctl', 'status', unit, '--no-pager'], options);
    proc.stream(chunk => { output += chunk });
    try {
        output += await proc;
    } catch (err) {
        if (!output.trim() || !err || typeof err !== 'object' || !('exit_status' in err) || err.exit_status !== 3)
            throw err;
    }
    if (!output.trim()) throw new Error('No status output from systemd.');
    return output;
}

// Schedule the next poll only after completion; discard late results after cleanup.
export function poll<T>(read: () => Promise<T>, update: (value: T | null, error: string) => void) {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
        try {
            const value = await read();
            if (!stopped) update(value, '');
        } catch (err) {
            if (!stopped) update(null, errorMessage(err));
        }
        if (!stopped) timer = setTimeout(refresh, 4000);
    }
    refresh();
    return () => {
        stopped = true;
        clearTimeout(timer);
    };
}
