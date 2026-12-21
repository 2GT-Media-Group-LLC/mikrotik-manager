/**
 * How to update, for both ways of installing (#699). The source compose file
 * builds backend and nginx itself, so `docker compose pull` skips them there,
 * and the published-images compose file has to be named with -f. The server
 * can't tell which one it was started with, so both are shown.
 */
export const UPDATE_PUBLISHED =
  'docker compose -f docker-compose.ghcr.yml pull && docker compose -f docker-compose.ghcr.yml up -d';
export const UPDATE_FROM_SOURCE = 'git pull && docker compose up -d --build backend nginx';

export default function UpdateCommands({ className = '' }: { className?: string }) {
  const code = 'font-mono text-[11px] break-all';
  return (
    <ul className={`space-y-0.5 ${className}`}>
      <li>Published images: <code className={code}>{UPDATE_PUBLISHED}</code></li>
      <li>From source (git checkout): <code className={code}>{UPDATE_FROM_SOURCE}</code></li>
    </ul>
  );
}
