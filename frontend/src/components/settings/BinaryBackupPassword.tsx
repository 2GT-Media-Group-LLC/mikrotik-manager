import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { backupsApi } from '../../services/api';

/**
 * The password binary backups (#641) are saved with. Never shown once set:
 * the page only says whether there is one.
 */
export default function BinaryBackupPassword({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: ['binary-backup-password'],
    queryFn: () => backupsApi.binaryPassword().then((r) => r.data),
    enabled: canEdit,
  });
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const save = useMutation({
    mutationFn: (password: string | null) => backupsApi.setBinaryPassword(password).then((r) => r.data),
    onSuccess: (d) => {
      qc.setQueryData(['binary-backup-password'], d);
      setValue('');
      setError('');
    },
    onError: (e: unknown) => setError((e as { response?: { data?: { error?: string } } })?.response?.data?.error || 'Couldn’t save'),
  });
  if (!canEdit) return null;
  const bad = /[\r\n]/.test(value) ? "The password can't contain line breaks." : value.length > 128 ? 'At most 128 characters.' : '';

  return (
    <div className="space-y-2">
      <label htmlFor="binary-backup-password" className="block text-xs font-medium text-ink-3">
        Binary backup password {data && <span className="font-normal">({data.set ? 'set' : 'none: binary backups are not encrypted by RouterOS'})</span>}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <input
          id="binary-backup-password"
          type="password"
          autoComplete="new-password"
          className="input w-64 max-w-full text-sm"
          placeholder={data?.set ? 'Type a new password to change it' : 'Optional'}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <button type="button" className="btn-primary text-sm" disabled={!value || !!bad || save.isPending}
          onClick={() => save.mutate(value)}>
          {data?.set ? 'Change' : 'Set'}
        </button>
        {data?.set && (
          <button type="button" className="btn-secondary text-sm" disabled={save.isPending} onClick={() => save.mutate(null)}>
            Remove
          </button>
        )}
      </div>
      {(bad || error) && <p className="text-xs text-red-600">{bad || error}</p>}
      <p className="text-xs text-ink-3">
        You need this password to load the backup on a router, so keep it somewhere safe. Changing it affects new
        backups only; older ones keep the password they were saved with.
      </p>
    </div>
  );
}
