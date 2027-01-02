import { X } from 'lucide-react';
import type { TopologyNode } from '../../types';
import MonitorStatus from './MonitorStatus';

/** A monitored map node's state and history, for someone who can't edit the node (#708). */
export default function NodeMonitorDialog({ node, onClose }: { node: TopologyNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label={node.name} className="card w-full max-w-md mx-4 p-5 space-y-3 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-semibold text-gray-900 dark:text-white min-w-0 break-words">{node.name}</h3>
          <button type="button" aria-label="Close" onClick={onClose} className="text-gray-400 hover:text-gray-600"><X className="w-5 h-5" /></button>
        </div>
        <MonitorStatus subject={{ node: node.id }} />
      </div>
    </div>
  );
}
