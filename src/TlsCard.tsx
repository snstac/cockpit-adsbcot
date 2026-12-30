import React, { useState } from 'react';
import { Card, CardBody, CardExpandableContent, CardHeader, CardTitle } from '@patternfly/react-core/dist/esm/components/Card/index.js';
import { Alert } from '@patternfly/react-core/dist/esm/components/Alert/index.js';
import cockpit from 'cockpit';
import { errorMessage } from './backend';
import { installTls, kinds, type Kind } from './tls';
import type { Form } from './config';

const _ = cockpit.gettext;
const labels = { cert: _('Client certificate'), key: _('Client key'), ca: _('CA bundle (optional)') };

type Props = {
    disabled: boolean;
    password: string;
    onBusy: (value: boolean) => void;
    onInstalled: (paths: Partial<Form>) => void;
};

export function TlsCard({ disabled, password, onBusy, onInstalled }: Props) {
    const [expanded, setExpanded] = useState(false);
    const [error, setError] = useState('');

    async function submit(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (disabled) return;
        const form = event.currentTarget;
        const files: Partial<Record<Kind, File>> = {};
        for (const kind of kinds) {
            const element = form.elements.namedItem('tls-' + kind);
            if (element instanceof HTMLInputElement && element.files?.[0]) files[kind] = element.files[0];
        }
        setError('');
        onBusy(true);
        try {
            onInstalled(await installTls(files, password));
            form.reset();
        } catch (err) {
            setError(_('TLS install failed: ') + errorMessage(err));
        } finally {
            onBusy(false);
        }
    }

    return (
        <Card className="adsbcot-expandable-card" isExpanded={expanded} data-testid="adsbcot-tls-card">
            <CardHeader
                className="ct-card-expandable-header"
                onExpand={() => setExpanded(!expanded)}
                toggleButtonProps={{ id: 'adsbcot-tls-expand', 'aria-label': _('Toggle TLS upload') }}
            >
                <CardTitle>{_('TLS certificates')}</CardTitle>
            </CardHeader>
            <CardExpandableContent>
                <CardBody>
                    <p>{_('Install PEM files in /etc/adsbcot/tls. For encrypted keys, enter PYTAK_TLS_CLIENT_PASSWORD below first.')}</p>
                    {error && <Alert variant="danger" title={error} />}
                    <form onSubmit={event => submit(event)}>
                        <fieldset disabled={disabled}>
                            {kinds.map(kind => (
                                <label key={kind} className="adsbcot-upload">
                                    {labels[kind]}
                                    <input name={'tls-' + kind} type="file" accept={kind === 'key' ? '.key,.pem' : '.crt,.pem,.cer'} />
                                </label>
                            ))}
                            <button type="submit" className="pf-c-button pf-m-primary">{_('Install TLS files')}</button>
                        </fieldset>
                    </form>
                </CardBody>
            </CardExpandableContent>
        </Card>
    );
}
