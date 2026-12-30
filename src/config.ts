import { CONF_PARAMS, configKeys, type ConfigKey } from './conf';

export type Form = Record<ConfigKey, string>;
type Assignment = { index: number; prefix: string; suffix: string };
export type Config = {
    lines: string[];
    values: Form;
    assignments: Partial<Record<ConfigKey, Assignment>>;
};

const keys = new Set<string>(configKeys);
const isKnown = (key: string): key is ConfigKey => keys.has(key);

function checkLine(value: string) {
    if (/[\r\n\0]/.test(value))
        throw new Error('Line breaks and NUL are not allowed.');
}

// Support one physical line per assignment. Never interpret the next line of a
// continuation as an independent setting, even for an unfamiliar variable.
function readValue(raw: string) {
    const quote = raw[0] === '"' || raw[0] === "'" ? raw[0] : '';
    let value = '';
    let pending = '';
    for (let i = quote.length; i < raw.length; i++) {
        const ch = raw[i];
        if (ch === quote) {
            const suffix = raw.slice(i + 1);
            if (!/^(?:[ \t]+[#;].*|[ \t]*)$/.test(suffix))
                throw new Error('Unexpected text after closing quote.');
            return { value, suffix };
        }
        if (!quote && (ch === ' ' || ch === '\t')) {
            pending += ch;
            continue;
        }
        if (pending && (ch === '#' || ch === ';'))
            return { value, suffix: pending + raw.slice(i) };
        value += pending;
        pending = '';
        if (ch === '\\' && quote !== "'") {
            const next = raw[++i];
            if (!next)
                throw new Error('Unsupported continuation or trailing escape.');
            if (quote && !'\\"$`'.includes(next)) value += '\\';
            value += next;
        } else {
            value += ch;
        }
    }
    if (quote) throw new Error('Unterminated quoted value.');
    return { value, suffix: pending };
}

export function parseConfig(content: string): Config {
    const lines = content.split('\n');
    const values = Object.fromEntries(configKeys.map(key => [key, CONF_PARAMS[key].defaultValue])) as Form;
    const assignments: Config['assignments'] = {};
    lines.forEach((line, index) => {
        const text = line.replace(/\r$/, '');
        try {
            checkLine(text);
            if (/^\s*(?:[#;]|$)/.test(text)) return;
            const match = /^([ \t]*(?:export[ \t]+)?([A-Za-z_]\w*)[ \t]*=[ \t]*)(.*)$/s.exec(text);
            if (!match) throw new Error('Expected NAME=value.');
            const [, prefix, key, raw] = match;
            const emptyWithComment = /[ \t]$/.test(prefix) && /^[#;]/.test(raw);
            const { value, suffix } = emptyWithComment ? { value: '', suffix: ' ' + raw } : readValue(raw);
            if (isKnown(key)) {
                // As in systemd, the last assignment wins. Keep earlier ones intact.
                assignments[key] = { index, prefix, suffix: suffix + line.slice(text.length) };
                values[key] = value;
            }
        } catch (error) {
            throw new Error(`Line ${index + 1}: ${error instanceof Error ? error.message : 'Invalid assignment.'}`);
        }
    });
    return { lines, values, assignments };
}

function quoteValue(value: string) {
    checkLine(value);
    if (/^[\w@%+=:,./-]+$/.test(value)) return value;
    return '"' + value.replace(/[\\"$`]/g, '\\$&') + '"';
}

export function serializeConfig(config: Config, form: Form): string {
    const lines = [...config.lines];
    const added: string[] = [];
    for (const key of configKeys) {
        const value = form[key];
        const assignment = config.assignments[key];
        if (assignment) {
            if (value !== config.values[key]) {
                const { index, prefix, suffix } = assignment;
                lines[index] = prefix + quoteValue(value) + suffix;
            }
        } else if (CONF_PARAMS[key].required || value !== CONF_PARAMS[key].defaultValue) {
            added.push(`${key}=${quoteValue(value)}`);
        }
    }
    const original = lines.join('\n');
    if (!added.length) return original;
    const newline = original.includes('\r\n') ? '\r\n' : '\n';
    const separator = original && !original.endsWith('\n') ? newline : '';
    return original + separator + ['# Added by Cockpit ADSBCOT', ...added, ''].join(newline);
}

export function validateField(key: ConfigKey, value: string): string {
    const def = CONF_PARAMS[key];
    if (!value) return def.required ? 'A value is required.' : '';
    if (/[\r\n\0]/.test(value)) return 'Line breaks and NUL are not allowed.';
    if (def.validation && !def.validation.test(value)) return `Invalid ${def.type} value.`;
    if (def.type === 'number') {
        const n = Number(value);
        if (!Number.isSafeInteger(n)) return 'Enter a whole number within the supported range.';
        if (def.range && (n < def.range[0] || n > def.range[1]))
            return `Value must be between ${def.range[0]} and ${def.range[1]}.`;
    }
    if (def.type === 'url') {
        if (value.includes('\\') || /:\/\/[^/]*:(?:\/|$)/.test(value)) return 'Invalid URL or port.';
        try {
            const url = new URL(value);
            if (['file:', 'unix:'].includes(url.protocol)) {
                if (!url.pathname.startsWith('/') || url.pathname === '/') return 'Specify an absolute file path.';
            } else if (!url.hostname || url.port === '0') {
                return 'Specify a host and a valid port.';
            }
        } catch {
            return 'Invalid URL or port.';
        }
    }
    return '';
}

export function validateForm(form: Form) {
    const errors: Partial<Form> = {};
    for (const key of configKeys) {
        const error = validateField(key, form[key]);
        if (error) errors[key] = error;
    }
    return errors;
}
