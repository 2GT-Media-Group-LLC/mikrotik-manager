import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader2, Pencil, X } from 'lucide-react';
import { remoteSitesApi, type RemoteSite } from '../../services/api';
import { apiErrorMessage } from '../../utils/apiError';
import { checkSiteName } from '../../utils/remoteSiteWizard';
import { Notice, fieldError, hint } from './parts';
import { REMOTE_SITES_KEY } from './queries';

/** Rename a remote site (#756). Only MikroMan keeps the name, so there is nothing to review on a router. */
export default function RenameRemoteSiteModal({ site, onClose }: { site: RemoteSite; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(site.name);
  const problem = checkSiteName(name);
  const same = name.trim() === site.name;
  const rename = useMutation({
    mutationFn: () => remoteSitesApi.rename(site.id, name.trim()),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: REMOTE_SITES_KEY });
      onClose();
    },
  });

  return (
    <div className="fixed inset-0 !mt-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-sm">
      <div className="card w-full max-w-md mx-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between p-5 border-b border-gray-200 dark:border-slate-700">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white flex items-center gap-2">
            <Pencil className="w-4 h-4" /> Rename Remote Site
          </h2>
          <button onClick={onClose} className="p-1 rounded text-gray-400 hover:text-gray-600 dark:hover:text-slate-300" aria-label="Close">
            <X className="w-5 h-5" />
          </button>
        </div>
        <form className="p-5 space-y-4" onSubmit={(e) => { e.preventDefault(); if (!problem && !same && !rename.isPending) rename.mutate(); }}>
          <div>
            <label className="label" htmlFor="remote-site-rename">Site name *</label>
            {/* One over the 100 the server takes, so a pasted longer name shows its error instead of being cut short unseen. */}
            <input id="remote-site-rename" className="input" value={name} maxLength={101} autoFocus
              onChange={(e) => setName(e.target.value)} aria-invalid={problem !== null} />
            {problem ? <p className={fieldError}>{problem}</p> : (
              <p className={hint}>
                Only the name in MikroMan changes. The tunnel and the routers stay as they are
                {site.has_device ? ', and so does the name of the site’s device' : ''}.
              </p>
            )}
          </div>
          {rename.error && <Notice tone="bad">{apiErrorMessage(rename.error, 'Couldn’t rename the site')}</Notice>}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn-primary inline-flex items-center gap-2" disabled={problem !== null || same || rename.isPending}>
              {rename.isPending && <Loader2 className="w-4 h-4 animate-spin" />} {rename.isPending ? 'Renaming…' : 'Rename'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
