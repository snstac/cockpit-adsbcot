import { describe, expect, it } from 'vitest';
import { parseConfig, serializeConfig, validateField, validateForm } from './config';
import type { ConfigKey } from './conf';

describe('EnvironmentFile editing', () => {
    it.each([
        '', ' ', '\t leading and trailing \t', 'a=b=c', "it's quoted", '"inner"', '#tag;value',
        'a # b', 'a; b', 'C:\\private\\key\\', 'a\\"b', '$VAR and `cmd`', 'p@ss&word!', 'Åä航空',
        '\\$', '\\`', '\\n', '  \\ " \\  ', 'https://host/a?b=c&d=e#f',
    ])('saves and reloads %j without accumulating escapes', value => {
        const config = parseConfig('PYTAK_TLS_CLIENT_PASSWORD=old\n');
        const form = { ...config.values, PYTAK_TLS_CLIENT_PASSWORD: value };
        const text = serializeConfig(config, form);
        const reloaded = parseConfig(text);
        expect(reloaded.values).toEqual(form);
        expect(serializeConfig(reloaded, reloaded.values)).toBe(text);
    });

    it('edits only the effective key, preserving formatting, CRLF and no terminal newline', () => {
        const text = [
            ' # banner', '; more', '', 'UNKNOWN="other # value"', 'export X=abc=def',
            'COT_URL=tls://example:8089', 'DEBUG=no', '  export\tDEBUG = "yes"   # keep', 'OTHER=1',
        ].join('\r\n');
        const config = parseConfig(text);
        expect(config.values.DEBUG).toBe('yes');
        expect(config.values).not.toHaveProperty('UNKNOWN');
        expect(serializeConfig(config, config.values)).toBe(text);
        expect(serializeConfig(config, { ...config.values, DEBUG: 'false' })).toBe(text.replace('"yes"', 'false'));
    });

    it('decodes escapes according to quote context, not by shell expansion', () => {
        const { values } = parseConfig([
            "COT_ICON='  $abc\\x  '", 'COT_CAVEAT="a\\$b\\`c\\\\d\\q\\"e"', 'COT_RELTO=raw\\ value\\  # note',
            'EXTRA_ARGS=--data=#x   ', 'POLL_INTERVAL=', 'LOG_LEVEL=""', "DEBUG=''",
        ].join('\n'));
        expect(values).toMatchObject({
            COT_ICON: '  $abc\\x  ',
            COT_CAVEAT: 'a$b`c\\d\\q"e',
            COT_RELTO: 'raw value ',
            EXTRA_ARGS: '--data=#x',
            POLL_INTERVAL: '',
            LOG_LEVEL: '',
            DEBUG: '',
        });
    });

    it('appends required and changed fields only, including explicit clears of nonempty defaults', () => {
        const config = parseConfig('# keep\r\n');
        const text = serializeConfig(config, { ...config.values, LOG_LEVEL: '' });
        expect(text).toBe('# keep\r\n# Added by Cockpit ADSBCOT\r\nLOG_LEVEL=""\r\nCOT_URL=udp+wo://239.2.3.1:6969\r\n');
        expect(parseConfig(text).values.LOG_LEVEL).toBe('');
    });

    it('distinguishes a comment after empty whitespace from a literal leading hash', () => {
        const config = parseConfig('EXTRA_ARGS= # note\nCOT_ICON=#tag');
        expect(config.values.EXTRA_ARGS).toBe('');
        expect(config.values.COT_ICON).toBe('#tag');
        const text = serializeConfig(config, { ...config.values, EXTRA_ARGS: 'new value' });
        expect(text).toContain('EXTRA_ARGS= "new value" # note');
    });

    it.each(['DEBUG', '1BAD=x', 'DEBUG="unfinished', "DEBUG='no", 'DEBUG="x"oops', 'EXTRA_ARGS=end\\',
        'UNKNOWN="multiline\nDEBUG=true\n"', 'COT_ICON=bad\0value', 'DEBUG=x\ry'])('refuses ambiguous line %j', line => {
        expect(() => parseConfig('# heading\n' + line)).toThrow(/Line 2/);
    });

    it.each(['\r', '\n', '\0'])('rejects unsafe form delimiters %j even during serialization', delimiter => {
        const config = parseConfig('');
        const form = { ...config.values, EXTRA_ARGS: 'value' + delimiter + 'DEBUG=true' };
        expect(validateForm(form)).toHaveProperty('EXTRA_ARGS');
        expect(() => serializeConfig(config, form)).toThrow(/Line breaks/);
    });
});

describe('ADSBCOT form validation', () => {
    const invalid: [ConfigKey, string][] = [
        ['COT_URL', ''], ['COT_URL', ' '], ['COT_URL', 'tls://:8089'], ['COT_URL', 'https://host:65536'],
        ['COT_URL', 'ftp://host'], ['COT_URL', 'tls://host:'], ['COT_URL', 'https://host\\path'],
        ['FEED_URL', 'unix://relative'], ['FEED_URL', 'tcp+raw://a b'],
        ['FEED_URL', 'tcp+raw://host:0'], ['POLL_INTERVAL', '0'], ['POLL_INTERVAL', '3601'],
        ['POLL_INTERVAL', '1.5'], ['TAK_PROTO', '1e2'], ['ALT_UPPER', '9'.repeat(50)],
        ['DEBUG', 'maybe'], ['COT_ACCESS', 'unknown'], ['LOG_LEVEL', 'TRACE'], ['COT_TYPE', 'a b'],
        ['PYTAK_TLS_CLIENT_KEY', 'relative.key'], ['PREF_PACKAGE', '/bad path'],
    ];
    it.each(invalid)('rejects %s=%j', (key, value) => {
        expect(validateField(key, value)).not.toBe('');
    });

    it('accepts defaults, optional empty fields, bounds and supported schemes', () => {
        expect(validateForm(parseConfig('').values)).toEqual({});
        for (const value of ['1', '3600', '']) expect(validateField('POLL_INTERVAL', value)).toBe('');
        for (const value of ['yes', 'No', '0', '1', 'TRUE', '']) expect(validateField('DEBUG', value)).toBe('');
        for (const value of ['tcp+beast://host:30005', 'unix:///run/socket', 'file:///tmp/data.json'])
            expect(validateField('FEED_URL', value)).toBe('');
    });
});
