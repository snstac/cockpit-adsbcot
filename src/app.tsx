/*
 * Copyright Sensors & Signals LLC https://www.snstac.com/
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert } from '@patternfly/react-core/dist/esm/components/Alert/index.js';
import {
    DataList,
    DataListCell,
    DataListItem,
    DataListItemCells,
    DataListItemRow,
} from '@patternfly/react-core/dist/esm/components/DataList/index.js';
import {
    Card,
    CardBody,
    CardExpandableContent,
    CardHeader,
    CardTitle,
} from '@patternfly/react-core/dist/esm/components/Card/index.js';
import { Checkbox } from '@patternfly/react-core';

import cockpit from 'cockpit';

import type { ToastMessage } from '@snstac/cockpit-shared';

import { CONF_PARAMS, configKeys, type ConfigKey } from './conf';
import { parseConfig, validateForm, type Form } from './config';
import { controlService, errorMessage, poll, saveConfig, statusOutput, watchConfig, type Snapshot } from './backend';
import { ServiceCard } from './ServiceCard';
import { TlsCard } from './TlsCard';

const _ = cockpit.gettext;
const SERVICE_NAME = 'adsbcot';

function StatusOutput() {
    const [status, setStatus] = useState(_('Loading...'));
    useEffect(() => poll(statusOutput, (output, error) => {
        setStatus(output ?? _('Failed to get status: ') + error);
    }), []);
    return <pre className="adsbcot-status">{status}</pre>;
}

function Field({ name, value, onChange }: { name: ConfigKey; value: string; onChange: (value: string) => void }) {
    const def = CONF_PARAMS[name];
    const id = 'envvar-input-' + name;
    const options = def.type === 'boolean' ? ['true', 'false'] : def.options;
    if (options) {
        // Never display the first option for an empty, alternate or invalid disk value.
        const choices = def.required ? options : ['', ...options];
        return (
            <select id={id} value={value} onChange={ev => onChange(ev.target.value)}>
                {!choices.includes(value) && <option value={value}>{value}</option>}
                {choices.map(opt => <option key={opt} value={opt}>{opt || _('Empty')}</option>)}
            </select>
        );
    }
    return (
        <input
            id={id}
            type={/PASSWORD|PASSPHRASE/.test(name) ? 'password' : 'text'}
            inputMode={def.type === 'number' ? 'numeric' : 'text'}
            value={value}
            onChange={ev => onChange(ev.target.value)}
            style={{ fontFamily: 'monospace' }}
        />
    );
}

export const Application: React.FC = () => {
    const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
    const [envVarForm, setEnvVarForm] = useState<Form>(() => parseConfig('').values);
    const formErrors = validateForm(envVarForm);
    const [configLoadError, setConfigLoadError] = useState('');
    const [dirty, setDirty] = useState(false);
    const editing = useRef(false);
    const [toast, setToast] = useState<ToastMessage | null>(null);
    const [saveBusy, setSaveBusy] = useState(false);
    const [tlsBusy, setTlsBusy] = useState(false);
    const [saveAndRestart, setSaveAndRestart] = useState(false);
    const disabled = !snapshot || !!configLoadError || saveBusy || tlsBusy;

    const [isConfigExpanded, setIsConfigExpanded] = useState(true);
    const [isDebugExpanded, setIsDebugExpanded] = useState(false);
    const [isAdvancedExpanded, setIsAdvancedExpanded] = useState(false);

    const [logsOutput, setLogsOutput] = useState<string>('');
    const logFollowProcess = useRef<cockpit.Spawn<string> | null>(null);

    const apply = useCallback((next: Snapshot) => {
        setSnapshot(next);
        setEnvVarForm(next.config.values);
        setConfigLoadError('');
        setDirty(false);
        editing.current = false;
    }, []);

    useEffect(() => watchConfig(next => {
        if (!editing.current) apply(next);
        else setConfigLoadError('');
    }, message => {
        setConfigLoadError(_('Failed to load configuration: ') + message);
    }), [apply]);

    function edit(changes: Partial<Form>) {
        editing.current = true;
        setEnvVarForm(prev => ({ ...prev, ...changes }));
        setDirty(true);
    }

    async function handleEnvVarFormSubmit(event: React.FormEvent) {
        event.preventDefault();
        if (!snapshot || disabled) return;
        const invalid = Object.keys(formErrors);
        if (invalid.length) {
            setToast({ variant: 'danger', title: _('Fix validation errors before saving: ') + invalid.join(', ') });
            return;
        }
        setSaveBusy(true);
        editing.current = true;
        try {
            apply(await saveConfig(snapshot, envVarForm));
            if (saveAndRestart) {
                try {
                    await controlService('restart');
                    setToast({ variant: 'success', title: _('Configuration saved and service restarted.') });
                } catch (err) {
                    setToast({ variant: 'warning', title: _('Saved, but restart failed: ') + errorMessage(err) });
                }
            } else {
                setToast({ variant: 'success', title: _('Configuration saved.') });
            }
        } catch (err) {
            editing.current = dirty;
            setToast({ variant: 'danger', title: _('Failed to update configuration file: ') + errorMessage(err) });
        } finally {
            setSaveBusy(false);
        }
    }

    async function showServiceLogs() {
        if (logFollowProcess.current) return;
        try {
            const output = await cockpit.spawn(['journalctl', '-u', SERVICE_NAME, '--no-pager', '--since', 'today'], {
                superuser: 'try', err: 'message',
            });
            if (!logFollowProcess.current) setLogsOutput(output || _('No logs found for this service.'));
        } catch (err) {
            setLogsOutput(_('Failed to retrieve service logs: ') + errorMessage(err));
        }
    }

    function stopFollowingLogs() {
        const proc = logFollowProcess.current;
        logFollowProcess.current = null;
        proc?.close();
        setLogsOutput(_('Stopped following logs.'));
    }

    function followServiceLogs() {
        if (logFollowProcess.current) return;
        setLogsOutput('');
        try {
            const proc = cockpit.spawn(['journalctl', '-u', SERVICE_NAME, '-f', '--no-pager'], {
                superuser: 'try', err: 'message',
            });
            logFollowProcess.current = proc;
            proc.stream(data => {
                if (logFollowProcess.current === proc) setLogsOutput(prev => (prev + data).slice(-100000));
            });
            proc.fail(err => {
                if (logFollowProcess.current === proc) setLogsOutput(_('Failed to follow logs: ') + errorMessage(err));
            });
            proc.always(() => {
                if (logFollowProcess.current === proc) logFollowProcess.current = null;
            });
        } catch (err) {
            logFollowProcess.current = null;
            setLogsOutput(_('Failed to follow logs: ') + errorMessage(err));
        }
    }

    useEffect(() => () => {
        const proc = logFollowProcess.current;
        logFollowProcess.current = null;
        proc?.close();
    }, []);

    return (
        <div data-testid="adsbcot-app">
            {toast && (
                <Alert
                    variant={toast.variant}
                    title={toast.title}
                    style={{ marginBottom: '1rem' }}
                    actionClose={
                        <button
                            type="button"
                            className="pf-c-button pf-m-plain"
                            onClick={() => setToast(null)}
                            aria-label={_('Dismiss')}
                        >
                            ×
                        </button>
                    }
                />
            )}

            <ServiceCard onToast={setToast} />
            <TlsCard
                disabled={disabled}
                password={envVarForm.PYTAK_TLS_CLIENT_PASSWORD}
                onBusy={setTlsBusy}
                onInstalled={paths => {
                    edit(paths);
                    setToast({ variant: 'success', title: _('TLS files installed. Save the configuration to apply the paths.') });
                }}
            />

            <Card
                className="adsbcot-expandable-card"
                isExpanded={isConfigExpanded}
                data-testid="adsbcot-config-card"
            >
                <CardHeader
                    className="ct-card-expandable-header"
                    onExpand={() => setIsConfigExpanded(!isConfigExpanded)}
                    toggleButtonProps={{
                        id: 'adsbcot-config-expand',
                        'aria-label': isConfigExpanded
                            ? _('Collapse configuration')
                            : _('Expand configuration'),
                    }}
                >
                    <CardTitle>
                        {_('Configuration')} {dirty ? `(${_('unsaved changes')})` : ''}
                    </CardTitle>
                </CardHeader>
                <CardExpandableContent>
                    {configLoadError && <Alert variant="danger" title={configLoadError} />}
                    <form onSubmit={event => handleEnvVarFormSubmit(event)}>
                        <fieldset disabled={disabled} className="adsbcot-config-form-layout" data-testid="adsbcot-config-form-layout">
                            <div className="adsbcot-config-body-scroll" data-testid="adsbcot-config-scroll">
                                <DataList aria-label={_('Environment Variable Configuration')}>
                                    {configKeys.map(key => {
                                        const def = CONF_PARAMS[key];
                                        return (
                                            <DataListItem key={key} aria-labelledby={`envvar-${key}`}>
                                                <DataListItemRow>
                                                    <DataListItemCells dataListCells={[
                                                        <DataListCell key="label">
                                                            <label id={`envvar-${key}`} htmlFor={`envvar-input-${key}`}>
                                                                <strong>{key}</strong>
                                                                {def.required && <span className="adsbcot-error"> {_('Required')}</span>}
                                                                <div>{def.description}</div>
                                                                <div>
                                                                    {_('Default')}: <code>{def.defaultValue}</code>
                                                                    {def.range && ` (${_('Range')}: ${def.range.join(' - ')})`}
                                                                    {def.options && ` (${_('Options')}: ${def.options.join(', ')})`}
                                                                </div>
                                                            </label>
                                                        </DataListCell>,
                                                        <DataListCell key="input">
                                                            <Field
                                                                name={key}
                                                                value={envVarForm[key]}
                                                                onChange={value => edit({ [key]: value })}
                                                            />
                                                            {formErrors[key] && (
                                                                <div className="adsbcot-error" role="alert">{formErrors[key]}</div>
                                                            )}
                                                        </DataListCell>,
                                                    ]}
                                                    />
                                                </DataListItemRow>
                                            </DataListItem>
                                        );
                                    })}
                                </DataList>
                            </div>
                            <div className="adsbcot-config-actions">
                                <Checkbox
                                    id="adsbcot-save-restart"
                                    label={_('Restart adsbcot after save')}
                                    isChecked={saveAndRestart}
                                    onChange={(_ev, checked) => setSaveAndRestart(checked)}
                                />
                                <button
                                    type="submit"
                                    className="pf-c-button pf-m-primary"
                                    style={{ marginTop: '1em', display: 'block' }}
                                    disabled={disabled}
                                >
                                    {saveBusy ? _('Saving…') : _('Validate & Save')}
                                </button>
                            </div>
                        </fieldset>
                    </form>
                </CardExpandableContent>
            </Card>

            <Card className="adsbcot-expandable-card" isExpanded={isDebugExpanded}>
                <CardHeader
                    className="ct-card-expandable-header"
                    onExpand={() => setIsDebugExpanded(!isDebugExpanded)}
                    toggleButtonProps={{
                        id: 'adsbcot-debug-expand',
                        'aria-label': isDebugExpanded
                            ? _('Collapse debug')
                            : _('Expand debug'),
                    }}
                >
                    <CardTitle>{_('Debug Logs')}</CardTitle>
                </CardHeader>
                <CardExpandableContent>
                    <CardBody>
                        <CardTitle>{_('Status Output')}</CardTitle>
                        {isDebugExpanded && <StatusOutput />}
                        <CardTitle>{_('Service Logs')}</CardTitle>
                        <div
                            style={{
                                display: 'flex',
                                gap: '1em',
                                flexWrap: 'wrap',
                                marginBottom: '1em',
                            }}
                        >
                            <button
                                type="button"
                                    className="pf-c-button pf-m-primary"
                                onClick={() => showServiceLogs()}
                            >
                                {_('Show Logs')}
                            </button>
                            <button
                                type="button"
                                className="pf-c-button pf-m-secondary"
                                onClick={() => followServiceLogs()}
                            >
                                {_('Follow Logs')}
                            </button>
                            <button
                                type="button"
                                className="pf-c-button pf-m-secondary"
                                onClick={() => stopFollowingLogs()}
                            >
                                {_('Stop Following')}
                            </button>
                        </div>
                        <pre
                            style={{
                                background: '#222',
                                color: '#eee',
                                padding: '1em',
                                borderRadius: '4px',
                                fontSize: '0.95em',
                                overflowX: 'auto',
                                maxHeight: 300,
                                minHeight: 100,
                            }}
                        >
                            {logsOutput || _('No logs to display.')}
                        </pre>
                    </CardBody>
                </CardExpandableContent>
            </Card>

            <Card className="adsbcot-expandable-card" isExpanded={isAdvancedExpanded}>
                <CardHeader
                    className="ct-card-expandable-header"
                    onExpand={() => setIsAdvancedExpanded(!isAdvancedExpanded)}
                    toggleButtonProps={{
                        id: 'adsbcot-advanced-expand',
                        'aria-label': isAdvancedExpanded
                            ? _('Collapse advanced')
                            : _('Expand advanced'),
                    }}
                >
                    <CardTitle>{_('Advanced Details')}</CardTitle>
                </CardHeader>
                <CardExpandableContent>
                    <CardBody>
                        <strong>{_('Raw Configuration File Contents')}:</strong>
                        <pre
                            style={{
                                background: '#222',
                                color: '#eee',
                                padding: '1em',
                                borderRadius: '4px',
                                fontSize: '0.95em',
                                overflowX: 'auto',
                                maxHeight: 300,
                                minHeight: 100,
                            }}
                        >
                            {snapshot?.config.lines.join('\n')}
                        </pre>
                    </CardBody>
                </CardExpandableContent>
            </Card>
        </div>
    );
};
