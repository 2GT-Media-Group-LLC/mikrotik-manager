import { useReducer, useState } from 'react';
import { useIsMutating, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Globe, X } from 'lucide-react';
import type { RemoteSite, RemoteSiteAddResponse, RemoteSiteHub } from '../../services/api';
import { closeWarning, initialWizard, siteExpired, wizardReducer, type HubOption } from '../../utils/remoteSiteWizard';
import { openingSiteKeys, siteKeysAfter, type SiteKeys } from '../../utils/remoteSiteKeys';
import HubStep from './HubStep';
import SiteStep from './SiteStep';
import ScriptStep from './ScriptStep';
import WaitStep from './WaitStep';
import AddStep from './AddStep';
import RemoveRemoteSiteModal from './RemoveRemoteSiteModal';
import { Notice, StepIndicator, Warnings } from './parts';
import { ADD_MUTATION_KEY, CREATE_MUTATION_KEY, REMOTE_SITES_KEY } from './queries';

/**
 * "Connect remote site" (#567): a router behind NAT dials a managed hub over
 * WireGuard and is then managed through the hub as its jump host.
 *
 * Hub → site (the hub's peer, under Change Guard) → script → first
 * handshake → add. The site's key pair is made here; its private key is
 * sealed in this component's state (remoteSiteKeys), goes only into the
 * script, and is gone when the dialog closes. Closing part-way keeps the
 * site: it can be resumed from the Remote sites list, at the handshake.
 * Closing is confirmed while the script is shown or a write is running.
 * Escape and the backdrop don't close it. Resuming a site that expired (S10)
 * opens straight at its removal, to start over.
 */
export default function ConnectRemoteSiteModal({ resume, onClose }: { resume?: RemoteSite; onClose: () => void }) {
  const qc = useQueryClient();
  const [state, dispatch] = useReducer(wizardReducer, resume, initialWizard);
  // Never sent, never stored: only the public half leaves this component.
  const [keys, setKeys] = useState<SiteKeys | null>(() => openingSiteKeys(!!resume));
  const creating = useIsMutating({ mutationKey: CREATE_MUTATION_KEY }) > 0;
  const adding = useIsMutating({ mutationKey: ADD_MUTATION_KEY }) > 0;
  const [picked, setPicked] = useState<{ option: HubOption; hub: RemoteSiteHub } | null>(null);
  const [created, setCreated] = useState<{ message?: string; warnings?: string[] } | null>(null);
  const [added, setAdded] = useState<RemoteSiteAddResponse | null>(null);
  /** The removal dialog, open; `expired`: the site's peer is already gone from the hub. */
  const [removing, setRemoving] = useState<{ expired: boolean } | null>(() => (resume && siteExpired(resume) ? { expired: true } : null));

  const hubName = state.site?.hub_name ?? picked?.hub.name;
  const site = state.site ? { ...state.site, hub_name: hubName } : null;

  const close = () => {
    const warn = closeWarning(state.step, !!keys && !!state.script, creating ? 'create' : adding ? 'add' : null);
    if (warn && !window.confirm(warn)) return;
    void qc.invalidateQueries({ queryKey: REMOTE_SITES_KEY });
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
      <div className="card w-full max-w-2xl mx-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between p-5 border-b border-gray-200 dark:border-slate-700">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white flex items-center gap-2">
            <Globe className="w-4 h-4" /> {resume ? `Remote site ${resume.name}` : 'Connect remote site'}
          </h2>
          <button onClick={close} className="p-1 rounded text-gray-400 hover:text-gray-600 dark:hover:text-slate-300" aria-label="Close">
            <X className="w-5 h-5" />
          </button>
        </div>
        <StepIndicator step={state.step} />

        {state.step === 'hub' && (
          <HubStep
            initialKey={state.hub ? `${state.hub.deviceId}:${state.hub.iface}` : null}
            onCancel={close}
            onNext={(option, hub) => {
              setPicked({ option, hub });
              dispatch({ type: 'pickHub', hub: { deviceId: hub.device_id, iface: option.iface } });
            }}
          />
        )}

        {state.step === 'site' && picked && keys && (
          <SiteStep
            option={picked.option}
            hub={picked.hub}
            keys={keys}
            onBack={() => dispatch({ type: 'back' })}
            onNotKept={() => setKeys(siteKeysAfter(keys, { type: 'created', kept: false }))}
            onCreated={(res, warnings) => {
              setCreated({ message: res.message, warnings });
              // createOutcome kept it, so both are there.
              dispatch({ type: 'created', site: res.remote_site!, script: res.script! });
              void qc.invalidateQueries({ queryKey: REMOTE_SITES_KEY });
            }}
          />
        )}

        {state.step === 'script' && site && state.script && keys && (
          <ScriptStep
            siteName={site.name}
            values={state.script}
            keys={keys}
            message={created?.message}
            warnings={created?.warnings}
            onDone={() => dispatch({ type: 'scriptDone' })}
          />
        )}

        {state.step === 'wait' && site && (
          <WaitStep
            site={site}
            hubName={hubName}
            resumed={!state.script}
            canGoBack={!!state.script && !!keys}
            onBack={() => dispatch({ type: 'back' })}
            onAdd={(status) => dispatch({ type: 'toAdd', status })}
            onRemove={(expired) => setRemoving({ expired })}
          />
        )}

        {state.step === 'add' && site && (
          <AddStep
            site={site}
            hubName={hubName}
            onBack={() => dispatch({ type: 'back' })}
            onAdded={(res) => {
              setAdded(res);
              dispatch({ type: 'added', deviceId: res.id });
              void qc.invalidateQueries({ queryKey: ['devices'] });
              void qc.invalidateQueries({ queryKey: REMOTE_SITES_KEY });
            }}
          />
        )}

        {state.step === 'done' && site && (
          <div className="p-5 space-y-4">
            <Notice tone="good">
              <p>
                {site.name} is managed through {hubName ?? 'its hub'}.{' '}
                {state.deviceId !== null && <Link className="underline font-medium" to={`/devices/${state.deviceId}`} onClick={onClose}>Open the device</Link>}
              </p>
            </Notice>
            <Warnings items={added?.warnings} />
            <div className="flex justify-end">
              <button type="button" className="btn-primary" onClick={close}>Done</button>
            </div>
          </div>
        )}
      </div>

      {removing && site && (
        <RemoveRemoteSiteModal
          site={site}
          expired={removing.expired}
          onClose={() => setRemoving(null)}
          onRemoved={() => {
            setRemoving(null);
            setCreated(null);
            setPicked(null);
            setKeys(siteKeysAfter(keys, { type: 'removed' }));
            dispatch({ type: 'restart' });
          }}
        />
      )}
    </div>
  );
}
