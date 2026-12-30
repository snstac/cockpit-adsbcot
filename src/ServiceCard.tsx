import React, { useEffect, useState } from 'react';
import { Alert } from '@patternfly/react-core/dist/esm/components/Alert/index.js';
import { Card, CardBody, CardTitle } from '@patternfly/react-core/dist/esm/components/Card/index.js';
import type { ToastMessage } from '@snstac/cockpit-shared';
import cockpit from 'cockpit';

import { controlService, errorMessage, poll, serviceState, type Action } from './backend';

const _ = cockpit.gettext;
const actions: Record<Action, string> = {
    start: _('Start'), stop: _('Stop'), restart: _('Restart'), enable: _('Enable'), disable: _('Disable'),
};

export function ServiceCard({ onToast }: { onToast: (toast: ToastMessage) => void }) {
    const [state, setState] = useState<Awaited<ReturnType<typeof serviceState>> | null>(null);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        if (!busy) {
            return poll(serviceState, (next, message) => {
                setState(next);
                setError(message);
            });
        }
    }, [busy]);

    async function run(action: Action) {
        setBusy(true);
        try {
            await controlService(action);
            onToast({ variant: 'success', title: _('Completed: ') + actions[action] });
        } catch (err) {
            onToast({ variant: 'danger', title: actions[action] + _(' failed: ') + errorMessage(err) });
        } finally {
            setState(null);
            setBusy(false);
        }
    }

    return (
        <Card data-testid="adsbcot-service-card">
            <CardTitle>{state?.description ?? 'adsbcot.service'}</CardTitle>
            <CardBody>
                {error
                    ? <Alert variant="danger" title={_('Cannot read service status: ') + error} />
                    : state
                        ? (
                            <div>
                                <strong>{state.active}</strong> ({state.sub})
                                {' '}{_('Load')}: {state.load} · {_('Enabled')}: {state.enabled}
                            </div>
                        )
                        : _('Checking service status…')}
                <div className="adsbcot-service-actions">
                    {(Object.keys(actions) as Action[]).map(action => (
                        <button
                            key={action}
                            type="button"
                            className={action === 'start' ? 'pf-c-button pf-m-primary' : 'pf-c-button pf-m-secondary'}
                            disabled={busy || !state || state.transitioning}
                            onClick={() => run(action)}
                        >
                            {actions[action]}
                        </button>
                    ))}
                </div>
                {state && <a href={state.docs} target="_blank" rel="noopener noreferrer">{_('Online Documentation')}</a>}
            </CardBody>
        </Card>
    );
}
