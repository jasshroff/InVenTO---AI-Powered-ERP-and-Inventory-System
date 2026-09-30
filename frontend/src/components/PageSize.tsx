/** Sets the printer page size for the current print view (A4 / A5 / 80 mm receipt roll). */
export default function PageSize({ paper }: { paper: string }) {
  const size = paper === 'A5' ? 'A5' : paper === 'thermal80' ? '80mm auto' : 'A4';
  const margin = paper === 'thermal80' ? '3mm' : '10mm';
  return <style>{`@media print { @page { size: ${size}; margin: ${margin}; } }`}</style>;
}
