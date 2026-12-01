import type { ReactNode } from 'react';

export default function SelectVisibleDevicesButton({
  devices, onSelect, children, className, title, disabled,
}: {
  devices: readonly { id: number }[];
  onSelect: (ids: number[]) => void;
  children: ReactNode;
  className: string;
  title?: string;
  disabled?: boolean;
}) {
  return (
    <button type="button" className={className} title={title} disabled={disabled}
      onClick={() => onSelect(devices.map((d) => d.id))}>
      {children}
    </button>
  );
}
