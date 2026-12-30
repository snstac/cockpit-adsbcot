import cockpit from 'cockpit';
import installScript from './install_tls.py?raw';
import type { Form } from './config';

export const tlsFields = {
    cert: 'PYTAK_TLS_CLIENT_CERT',
    key: 'PYTAK_TLS_CLIENT_KEY',
    ca: 'PYTAK_TLS_CLIENT_CAFILE',
} as const;
export type Kind = keyof typeof tlsFields;
export const kinds = Object.keys(tlsFields) as Kind[];
const names = { cert: 'client.crt', key: 'client.key', ca: 'ca.crt' };

function validatePem(kind: Kind, text: string) {
    const invalid = new Error('Expected ' + (kind === 'key' ? 'one PEM private key.' : 'PEM certificates only.'));
    let count = 0;
    let rest = text.trim();
    while (rest) {
        const block = /^-----BEGIN ([A-Z0-9 ]+)-----\n([\s\S]*?)\n-----END \1-----(?:\n|$)/.exec(rest);
        if (!block) throw invalid;
        const [, label, body] = block;
        if (kind === 'key') {
            if (count || !/^(?:(?:RSA|EC|DSA|ENCRYPTED) )?PRIVATE KEY$/.test(label)) throw invalid;
        } else if (label !== 'CERTIFICATE') throw invalid;

        const encoded = body.replace(/\n/g, '');
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 || btoa(atob(encoded)) !== encoded)
            throw invalid;
        count++;
        rest = rest.slice(block[0].length).trimStart();
    }
    if (!count) throw invalid;
}

type Upload = Partial<Record<Kind, Pick<File, 'size' | 'text'>>>;

export async function installTls(files: Upload, password: string): Promise<Partial<Form>> {
    const paths: Partial<Form> = {};
    const input: Partial<Record<Kind | 'password', string>> = {};
    for (const kind of kinds) {
        const file = files[kind];
        if (!file) continue;
        if (!file.size || file.size > 1024 * 1024)
            throw new Error(names[kind] + ': choose a non-empty PEM file up to 1 MiB.');
        try {
            const text = (await file.text()).replace(/\r\n/g, '\n');
            validatePem(kind, text);
            input[kind] = text.trim() + '\n';
            paths[tlsFields[kind]] = '/etc/adsbcot/tls/' + names[kind];
        } catch (err) {
            throw new Error(names[kind] + ': ' + (err instanceof Error ? err.message : 'Cannot read file.'));
        }
    }
    if (!Object.keys(paths).length) throw new Error('Choose at least one file to upload.');
    if (input.key || input.cert) input.password = password;

    await cockpit.spawn(['/usr/bin/python3', '-I', '-c', installScript], { superuser: 'require', err: 'message' })
            .input(JSON.stringify(input));
    return paths;
}
