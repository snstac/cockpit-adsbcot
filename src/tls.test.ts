import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installTls, type Kind } from './tls';

const { spawn, input } = vi.hoisted(() => ({ spawn: vi.fn(), input: vi.fn() }));
vi.mock('cockpit', () => ({ default: { spawn } }));

const pem = (label: string, body = 'AQID') => '-----BEGIN ' + label + '-----\n' + body + '\n-----END ' + label + '-----\n';
const cert = pem('CERTIFICATE');
const key = pem('PRIVATE KEY');
const file = (value: string) => new File([value], 'ignored.pem');

beforeEach(() => {
    input.mockReset().mockResolvedValue('');
    spawn.mockReset().mockReturnValue({ input });
});

describe('TLS upload preflight', () => {
    const invalid: [Kind, string][] = [
        ['cert', ''], ['key', '   '], ['cert', 'binary\0data'], ['ca', 'not PEM'],
        ['cert', key], ['key', cert], ['ca', cert + key], ['key', key + key],
        ['key', pem('PUBLIC KEY')], ['key', pem('OPENSSH PRIVATE KEY')],
        ['cert', cert + 'garbage'], ['cert', cert.replace('END CERTIFICATE', 'END OTHER')],
        ['key', pem('RSA PRIVATE KEY', '***')], ['cert', pem('CERTIFICATE', 'A')],
        ['ca', pem('CERTIFICATE', 'AB==')], ['key', pem('PRIVATE KEY', '')],
    ];
    it.each(invalid)('rejects malformed or misplaced %s (%#) before any privileged call', async (kind, value) => {
        await expect(installTls({ [kind]: file(value) }, '')).rejects.toThrow(/client\.|ca\.crt/);
        expect(spawn).not.toHaveBeenCalled();
    });

    it('rejects an empty selection', async () => {
        await expect(installTls({}, '')).rejects.toThrow(/at least one/);
        expect(spawn).not.toHaveBeenCalled();
    });

    it('does not read oversized uploads', async () => {
        const text = vi.fn();
        await expect(installTls({ key: { size: 1048577, text } }, '')).rejects.toThrow(/1 MiB/);
        expect(text).not.toHaveBeenCalled();
        expect(spawn).not.toHaveBeenCalled();
    });

    it('aborts the entire batch on a later read failure', async () => {
        const ca = { size: 8, text: vi.fn().mockRejectedValue(new Error('read failed')) };
        await expect(installTls({ cert: file(cert), ca }, '')).rejects.toThrow(/ca.crt: read failed/);
        expect(spawn).not.toHaveBeenCalled();
    });

    it.each(['PRIVATE KEY', 'RSA PRIVATE KEY', 'EC PRIVATE KEY', 'ENCRYPTED PRIVATE KEY'])(
        'sends %s, password and chains only via stdin and returns fixed paths', async label => {
            const files = {
                key: file(pem(label)),
                cert: file(cert.replace(/\n/g, '\r\n')),
                ca: file(cert + cert),
            };
            const paths = await installTls(files, 'test password');
            expect(paths).toEqual({
                PYTAK_TLS_CLIENT_CERT: '/etc/adsbcot/tls/client.crt',
                PYTAK_TLS_CLIENT_KEY: '/etc/adsbcot/tls/client.key',
                PYTAK_TLS_CLIENT_CAFILE: '/etc/adsbcot/tls/ca.crt',
            });
            expect(spawn).toHaveBeenCalledExactlyOnceWith(
                ['/usr/bin/python3', '-I', '-c', expect.stringContaining('load_cert_chain')],
                { superuser: 'require', err: 'message' }
            );
            expect(JSON.stringify(spawn.mock.calls)).not.toContain('test password');
            expect(JSON.parse(input.mock.calls[0][0])).toEqual({ cert, key: pem(label), ca: cert + cert, password: 'test password' });
        });

    it('does not send unrelated secrets or paths for a CA-only upload', async () => {
        expect(await installTls({ ca: file(cert) }, 'unused')).toEqual({ PYTAK_TLS_CLIENT_CAFILE: '/etc/adsbcot/tls/ca.crt' });
        expect(JSON.parse(input.mock.calls[0][0])).toEqual({ ca: cert });
    });

    it('propagates backend verification failures without returning paths', async () => {
        input.mockRejectedValue({ message: 'key mismatch' });
        await expect(installTls({ key: file(key) }, '')).rejects.toMatchObject({ message: 'key mismatch' });
    });
});
