'use client';

export type CertificateQrLayoutValue = {
  x: number;
  y: number;
  size?: number;
  enabled?: boolean;
  align?: 'left' | 'center' | 'right';
  x_manual?: number;
  y_manual?: number;
  show_label?: boolean;
  show_hostname?: boolean;
};

export default function CertificateQrLayoutControls({
  value,
  onChange,
  locale = 'tr',
}: {
  value: CertificateQrLayoutValue;
  onChange: (value: CertificateQrLayoutValue) => void;
  locale?: string;
}) {
  const isEn = locale === 'en';
  const updateNumber = (key: 'x' | 'y' | 'size', next: number) => {
    onChange({
      ...value,
      [key]: next,
      ...(key === 'x' ? { x_manual: next } : {}),
      ...(key === 'y' ? { y_manual: next } : {}),
    });
  };

  return (
    <div className="bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 rounded-xl p-5">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <h3 className="font-semibold text-neutral-900 dark:text-white">
            {isEn ? 'QR code placement' : 'QR kodu yerleşimi'}
          </h3>
          <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-1">
            {isEn ? 'Only certificates with a QR target URL display this area.' : 'Bu alan yalnızca QR hedef bağlantısı olan sertifikalarda görünür.'}
          </p>
        </div>
        <label className="inline-flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={value.enabled !== false}
            onChange={(event) => onChange({ ...value, enabled: event.target.checked })}
          />
          {isEn ? 'Enabled' : 'Etkin'}
        </label>
      </div>

      {value.enabled !== false && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {([
            ['x', isEn ? 'Horizontal position' : 'Yatay konum', 0, 100, value.x],
            ['y', isEn ? 'Vertical position' : 'Dikey konum', 0, 100, value.y],
            ['size', isEn ? 'QR size' : 'QR boyutu', 6, 24, value.size || 10],
          ] as const).map(([key, label, min, max, current]) => (
            <label key={key} className="block text-sm">
              <span className="flex justify-between mb-2"><span>{label}</span><span>{current}%</span></span>
              <input
                type="range"
                min={min}
                max={max}
                step="0.5"
                value={current}
                onChange={(event) => updateNumber(key, Number(event.target.value))}
                className="w-full"
              />
            </label>
          ))}
          <label className="inline-flex items-center gap-2 text-sm">
            <input type="checkbox" checked={value.show_label !== false} onChange={(event) => onChange({ ...value, show_label: event.target.checked })} />
            {isEn ? 'Show description' : 'Açıklamayı göster'}
          </label>
          <label className="inline-flex items-center gap-2 text-sm">
            <input type="checkbox" checked={value.show_hostname !== false} onChange={(event) => onChange({ ...value, show_hostname: event.target.checked })} />
            {isEn ? 'Show domain' : 'Alan adını göster'}
          </label>
        </div>
      )}
    </div>
  );
}
