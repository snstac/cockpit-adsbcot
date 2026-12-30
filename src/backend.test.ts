import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { controlService, errorMessage, poll, saveConfig, serviceState, statusOutput, watchConfig } from './backend';
import { parseConfig } from './config';

const { file, spawn } = vi.hoisted(() => ({ file: vi.fn(), spawn: vi.fn() }));
vi.mock('cockpit', () => ({ default: { file, spawn } }));

beforeEach(() => {
    file.mockReset();
    spawn.mockReset();
});

describe('Cockpit config file', () => {
    it('uses the initial watch tag, accepts a missing file and stops watching on cleanup', () => {
        const remove = vi.fn();
        const watch = vi.fn().mockReturnValue({ remove });
        file.mockReturnValue({ watch });
        const read = vi.fn();
        const error = vi.fn();
        const stop = watchConfig(read, error);
        expect(file).toHaveBeenCalledWith('/etc/default/adsbcot', { superuser: 'try' });
        const notify = watch.mock.calls[0][0];
        notify(null, '-', null);
        expect(read).toHaveBeenCalledWith({ config: parseConfig(''), tag: '-' });
        notify('DEBUG=yes', 'tag2', null);
        expect(read).toHaveBeenLastCalledWith({ config: parseConfig('DEBUG=yes'), tag: 'tag2' });
        expect(error).not.toHaveBeenCalled();
        stop?.();
        expect(remove).toHaveBeenCalledOnce();
    });

    it('does not replace a failed or malformed read with a saveable default form', () => {
        const watch = vi.fn();
        file.mockReturnValue({ watch });
        const read = vi.fn();
        const error = vi.fn();
        watchConfig(read, error);
        const notify = watch.mock.calls[0][0];
        notify(null, null, { message: 'Access denied' });
        expect(error).toHaveBeenLastCalledWith('Access denied');
        notify(null, 'tag', null);
        expect(error).toHaveBeenLastCalledWith(expect.stringContaining('Missing'));
        notify('EXTRA_ARGS="secret', 'tag', null);
        expect(error).toHaveBeenLastCalledWith('Line 1: Unterminated quoted value.');
        expect(read).not.toHaveBeenCalled();
    });

    it('reports synchronous channel setup errors', () => {
        file.mockImplementation(() => { throw new Error('Disconnected') });
        const error = vi.fn();
        watchConfig(vi.fn(), error);
        expect(error).toHaveBeenCalledWith('Disconnected');
    });

    it('conditionally replaces the watched version and retains the new tag', async () => {
        const replace = vi.fn().mockResolvedValue('new');
        file.mockReturnValue({ replace });
        const config = parseConfig('# note\nCOT_URL=tls://host:8089\nX=1\nDEBUG=0\n');
        const saved = await saveConfig({ config, tag: 'old' }, { ...config.values, DEBUG: 'true' });
        expect(replace).toHaveBeenCalledWith('# note\nCOT_URL=tls://host:8089\nX=1\nDEBUG=true\n', 'old');
        expect(saved.tag).toBe('new');
        expect(saved.config.values.DEBUG).toBe('true');
        expect(config.values.DEBUG).toBe('0');
    });

    it('propagates stale writes instead of retrying without the tag', async () => {
        const conflict = { problem: 'change-conflict', message: 'Conflict' };
        const replace = vi.fn().mockRejectedValue(conflict);
        file.mockReturnValue({ replace });
        const config = parseConfig('');
        await expect(saveConfig({ config, tag: 'old' }, config.values)).rejects.toBe(conflict);
        expect(errorMessage(conflict)).toMatch(/Reload/);
        expect(replace).toHaveBeenCalledOnce();
        expect(spawn).not.toHaveBeenCalled();
    });
});

function state(active: string, sub: string) {
    return [
        'Description=ADSBCOT = gateway', 'Documentation=man:adsbcot https://example.org/docs',
        'LoadState=loaded', 'ActiveState=' + active, 'SubState=' + sub, 'UnitFileState=enabled',
    ].join('\n');
}

describe('systemd', () => {
    afterEach(() => vi.useRealTimers());

    it('moves through starting, running, stopping, idle, failure and recovery without stale state', async () => {
        vi.useFakeTimers();
        const update = vi.fn();
        spawn.mockResolvedValueOnce(state('activating', 'start'))
                .mockResolvedValueOnce(state('active', 'running'))
                .mockResolvedValueOnce(state('deactivating', 'stop'))
                .mockResolvedValueOnce(state('inactive', 'dead'))
                .mockResolvedValueOnce(state('failed', 'failed'))
                .mockRejectedValueOnce({ message: 'No bus' })
                .mockResolvedValueOnce(state('active', 'running'));
        const stop = poll(serviceState, update);
        await vi.advanceTimersByTimeAsync(24000);
        expect(update.mock.calls.map(([value, error]) => [value?.active, value?.transitioning, error])).toEqual([
            ['activating', true, ''], ['active', false, ''], ['deactivating', true, ''],
            ['inactive', false, ''], ['failed', false, ''], [undefined, undefined, 'No bus'], ['active', false, ''],
        ]);
        expect(update.mock.calls[1][0]).toMatchObject({
            description: 'ADSBCOT = gateway', docs: 'https://example.org/docs', enabled: 'enabled', sub: 'running',
        });
        stop();
        await vi.advanceTimersByTimeAsync(8000);
        expect(spawn).toHaveBeenCalledTimes(7);
    });

    it('does not overlap long polls or deliver results after cleanup', async () => {
        vi.useFakeTimers();
        const read = vi.fn(() => new Promise<string>(resolve => setTimeout(() => resolve('late'), 12000)));
        const update = vi.fn();
        const stop = poll(read, update);
        await vi.advanceTimersByTimeAsync(9000);
        expect(read).toHaveBeenCalledOnce();
        stop();
        await vi.advanceTimersByTimeAsync(12000);
        expect(update).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });

    it.each([
        ['LoadState=not-found', 'not installed'], ['LoadState=masked', 'masked'],
        ['', 'missing LoadState'], ['LoadState=loaded\nActiveState=active', 'Incomplete'],
        [state('unexpected', 'running'), 'Unknown systemd service state'],
    ])('fails closed for %j', async (output, detail) => {
        spawn.mockResolvedValue(output);
        await expect(serviceState()).rejects.toThrow(detail);
    });

    it.each(['start', 'stop', 'restart', 'enable', 'disable'] as const)('sends %s to the fixed unit', async action => {
        spawn.mockResolvedValue('');
        await controlService(action);
        expect(spawn).toHaveBeenCalledWith(['systemctl', action, 'adsbcot.service'], { superuser: 'try', err: 'message' });
    });

    it('distinguishes a missing unit from a permission failure', async () => {
        spawn.mockRejectedValueOnce({ exit_status: 4 }).mockRejectedValueOnce({ problem: 'access-denied' });
        await expect(controlService('start')).rejects.toThrow('not found');
        await expect(controlService('stop')).rejects.toEqual({ problem: 'access-denied' });
        expect(errorMessage({ problem: 'access-denied' })).toBe('access-denied');
        expect(errorMessage({ exit_status: 1 })).toBe('Exit status 1');
        expect(errorMessage(null)).toMatch(/Unknown/);
    });

    it('retains streamed inactive/failed output on exit 3', async () => {
        const stream = (receive: (text: string) => void) => receive('Active: inactive (dead)');
        spawn.mockReturnValue(Object.assign(Promise.reject(new Error('inactive')), { stream }));
        await expect(statusOutput()).rejects.toThrow('inactive');
        spawn.mockReturnValue(Object.assign(Promise.reject(Object.assign(new Error(), { exit_status: 3 })), { stream }));
        await expect(statusOutput()).resolves.toContain('inactive (dead)');
    });

    it('rejects empty status and surfaces a real backend failure even with partial output', async () => {
        spawn.mockReturnValue(Object.assign(Promise.resolve(''), { stream: vi.fn() }));
        await expect(statusOutput()).rejects.toThrow('No status output');
        const stream = (receive: (text: string) => void) => receive('partial');
        spawn.mockReturnValue(Object.assign(Promise.reject(new Error('permission denied')), { stream }));
        await expect(statusOutput()).rejects.toThrow('permission denied');
    });
});
