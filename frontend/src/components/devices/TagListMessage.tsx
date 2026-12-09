import type { QueryStatus } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useIsFleetAdmin } from '../../hooks/useCanWrite';

export default function TagListMessage({ status }: { status: QueryStatus }) {
  const isFleetAdmin = useIsFleetAdmin();
  if (status === 'pending') return 'Loading tags…';
  if (status === 'error') return 'Could not load tags.';

  return (
    <>
      No tags yet.
      {isFleetAdmin && <> <Link to="/settings?tab=tags" className="underline">Create a tag</Link></>}
    </>
  );
}
