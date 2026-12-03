'use client';

import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'next/navigation';
import { FileSpreadsheet, Link2, QrCode, RefreshCw, ShieldCheck } from 'lucide-react';
import QRCode from 'qrcode';
import { normalizeCertificateQrUrl } from '@/app/lib/certificates/qrLinks';

type Organization = { id: number; slug: string; name: string };
type PreviewRow = {
  status: 'ready' | 'unchanged' | 'not_found';
  certificateId?: number;
  certificateNumber: string;
  fullName?: string;
  targetUrl: string;
  label: string;
  currentTargetUrl?: string | null;
  expectedUpdatedAt?: string;
};
type PreviewResult = {
  organizationSlug: string;
  courseName: string;
  rows: PreviewRow[];
  summary: { total: number; ready: number; unchanged: number; notFound: number };
};

export default function CertificateQrLinksPage() {
  const params = useParams();
  const locale = params.locale === 'en' ? 'en' : 'tr';
  const isEn = locale === 'en';
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationSlug, setOrganizationSlug] = useState('');
  const [courseName, setCourseName] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [certificateNumber, setCertificateNumber] = useState('');
  const [targetUrl, setTargetUrl] = useState('');
  const [qrLabel, setQrLabel] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const loadOrganizations = async () => {
      const response = await fetch('/api/certificates/organizations', { cache: 'no-store' });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || 'Organizations could not be loaded');
      const next = (payload.organizations || []) as Organization[];
      setOrganizations(next);
      if (next.length === 1) setOrganizationSlug(next[0].slug);
    };
    loadOrganizations().catch((loadError) => {
      setError(loadError instanceof Error ? loadError.message : 'Organizations could not be loaded');
    });
  }, []);

  const readyRows = useMemo(
    () => preview?.rows.filter((row) => row.status === 'ready') || [],
    [preview]
  );

  const normalizedTargetUrl = useMemo(() => normalizeCertificateQrUrl(targetUrl), [targetUrl]);

  useEffect(() => {
    let active = true;
    if (!normalizedTargetUrl) {
      setQrDataUrl('');
      return;
    }
    QRCode.toDataURL(normalizedTargetUrl, {
      width: 240,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#111111', light: '#ffffff' },
    })
      .then((dataUrl) => {
        if (active) setQrDataUrl(dataUrl);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [normalizedTargetUrl]);

  const createSinglePreview = async () => {
    if (!organizationSlug || !courseName.trim() || !certificateNumber.trim() || !normalizedTargetUrl) {
      setError(
        isEn
          ? 'Select an organization and course, then enter a certificate number and a valid HTTPS link.'
          : 'Kurum ve kurs seçin; ardından sertifika numarası ile geçerli bir HTTPS bağlantısı girin.'
      );
      return;
    }
    setLoading(true);
    setError(null);
    setMessage(null);
    setPreview(null);
    try {
      const response = await fetch('/api/certificates/qr-links/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          organizationSlug,
          courseName: courseName.trim(),
          certificateNumber: certificateNumber.trim(),
          targetUrl: normalizedTargetUrl,
          label: qrLabel.trim(),
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || 'Preview failed');
      setPreview(payload as PreviewResult);
    } catch (previewError) {
      setError(previewError instanceof Error ? previewError.message : 'Preview failed');
    } finally {
      setLoading(false);
    }
  };

  const createPreview = async () => {
    if (!file || !organizationSlug || !courseName.trim()) {
      setError(isEn ? 'Select an organization, course and Excel file.' : 'Kurum, kurs ve Excel dosyası seçin.');
      return;
    }
    setLoading(true);
    setError(null);
    setMessage(null);
    setPreview(null);
    try {
      const body = new FormData();
      body.append('file', file);
      body.append('organizationSlug', organizationSlug);
      body.append('courseName', courseName.trim());
      const response = await fetch('/api/certificates/qr-links/preview', {
        method: 'POST',
        body,
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const details = Array.isArray(payload.details) ? ` ${payload.details.join(' ')}` : '';
        throw new Error(`${payload.error || 'Preview failed'}.${details}`);
      }
      setPreview(payload as PreviewResult);
    } catch (previewError) {
      setError(previewError instanceof Error ? previewError.message : 'Preview failed');
    } finally {
      setLoading(false);
    }
  };

  const applyUpdates = async () => {
    if (!preview || readyRows.length === 0) return;
    setApplying(true);
    setError(null);
    setMessage(null);
    try {
      const response = await fetch('/api/certificates/qr-links', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          organizationSlug: preview.organizationSlug,
          courseName: preview.courseName,
          rows: readyRows.map((row) => ({
            certificateId: row.certificateId,
            targetUrl: row.targetUrl,
            label: row.label,
            expectedUpdatedAt: row.expectedUpdatedAt,
          })),
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || 'Update failed');
      setMessage(
        isEn
          ? `${payload.updated?.length || 0} certificate QR links updated.`
          : `${payload.updated?.length || 0} sertifikanın QR bağlantısı güncellendi.`
      );
      setPreview(null);
      setFile(null);
      setCertificateNumber('');
      setTargetUrl('');
      setQrLabel('');
    } catch (applyError) {
      setError(applyError instanceof Error ? applyError.message : 'Update failed');
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="min-h-screen bg-neutral-50 dark:bg-neutral-900 py-10">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="mb-8">
          <div className="flex items-center gap-3 mb-2">
            <div className="p-2 rounded-lg bg-red-100 dark:bg-red-900/30">
              <Link2 className="w-6 h-6 text-[#990000] dark:text-red-300" />
            </div>
            <h1 className="text-2xl font-semibold text-neutral-900 dark:text-white">
              {isEn ? 'Certificate QR Links' : 'Sertifika QR Bağlantıları'}
            </h1>
          </div>
          <p className="text-neutral-600 dark:text-neutral-400">
            {isEn
              ? 'Add one link manually or import Excel mappings; preview before updating existing certificates.'
              : 'Tek bağlantıyı manuel ekleyin veya Excel eşleşmelerini içe aktarın; mevcut sertifikaları güncellemeden önce önizleyin.'}
          </p>
        </div>

        <div className="bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 rounded-xl p-6 space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <label className="block">
              <span className="block text-sm font-medium mb-2">{isEn ? 'Organization' : 'Kurum'}</span>
              <select
                value={organizationSlug}
                onChange={(event) => { setOrganizationSlug(event.target.value); setPreview(null); }}
                className="w-full rounded-lg border border-neutral-300 dark:border-neutral-600 bg-white dark:bg-neutral-900 px-3 py-2"
              >
                <option value="">{isEn ? 'Select organization' : 'Kurum seçin'}</option>
                {organizations.map((organization) => (
                  <option key={organization.id} value={organization.slug}>{organization.name}</option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="block text-sm font-medium mb-2">{isEn ? 'Exact course name' : 'Kursun tam adı'}</span>
              <input
                value={courseName}
                onChange={(event) => { setCourseName(event.target.value); setPreview(null); }}
                placeholder="Uygulamalı Biyolojik Veri Analizi"
                className="w-full rounded-lg border border-neutral-300 dark:border-neutral-600 bg-white dark:bg-neutral-900 px-3 py-2"
              />
            </label>
          </div>

          <div className="rounded-xl border border-neutral-200 dark:border-neutral-700 p-5">
            <div className="flex items-center gap-2 mb-4">
              <QrCode className="w-5 h-5 text-[#990000]" />
              <h2 className="font-semibold">{isEn ? 'Add a single QR link' : 'Tek QR bağlantısı ekle'}</h2>
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-[1fr_180px] gap-5">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <label className="block">
                  <span className="block text-sm font-medium mb-2">{isEn ? 'Certificate number' : 'Sertifika numarası'}</span>
                  <input
                    value={certificateNumber}
                    onChange={(event) => { setCertificateNumber(event.target.value); setPreview(null); }}
                    maxLength={200}
                    className="w-full rounded-lg border border-neutral-300 dark:border-neutral-600 bg-white dark:bg-neutral-900 px-3 py-2"
                  />
                </label>
                <label className="block">
                  <span className="block text-sm font-medium mb-2">{isEn ? 'QR label (optional)' : 'QR açıklaması (isteğe bağlı)'}</span>
                  <input
                    value={qrLabel}
                    onChange={(event) => { setQrLabel(event.target.value.slice(0, 120)); setPreview(null); }}
                    maxLength={120}
                    placeholder={isEn ? 'View project' : 'Projeyi görüntüle'}
                    className="w-full rounded-lg border border-neutral-300 dark:border-neutral-600 bg-white dark:bg-neutral-900 px-3 py-2"
                  />
                </label>
                <label className="block md:col-span-2">
                  <span className="block text-sm font-medium mb-2">{isEn ? 'HTTPS link' : 'HTTPS bağlantısı'}</span>
                  <input
                    type="url"
                    value={targetUrl}
                    onChange={(event) => { setTargetUrl(event.target.value); setPreview(null); }}
                    maxLength={2048}
                    placeholder="https://example.com/project"
                    className="w-full rounded-lg border border-neutral-300 dark:border-neutral-600 bg-white dark:bg-neutral-900 px-3 py-2"
                  />
                  {targetUrl && !normalizedTargetUrl && (
                    <span className="block mt-1 text-xs text-red-600">
                      {isEn ? 'Enter a safe HTTPS link.' : 'Güvenli bir HTTPS bağlantısı girin.'}
                    </span>
                  )}
                </label>
                <div className="md:col-span-2">
                  <button
                    type="button"
                    onClick={createSinglePreview}
                    disabled={loading || applying || !normalizedTargetUrl}
                    className="inline-flex items-center px-4 py-2 rounded-lg bg-[#990000] hover:bg-[#7d0000] text-white disabled:opacity-50"
                  >
                    {loading ? <RefreshCw className="w-4 h-4 mr-2 animate-spin" /> : <QrCode className="w-4 h-4 mr-2" />}
                    {isEn ? 'Preview and match certificate' : 'QR önizle ve sertifikayı eşleştir'}
                  </button>
                </div>
              </div>
              <div className="min-h-44 rounded-lg border border-dashed border-neutral-300 dark:border-neutral-600 bg-neutral-50 dark:bg-neutral-900 flex items-center justify-center p-3">
                {qrDataUrl ? (
                  <div className="text-center">
                    <img src={qrDataUrl} alt={isEn ? 'QR preview' : 'QR önizlemesi'} className="w-36 h-36 mx-auto" />
                    <p className="mt-2 text-xs text-neutral-500 break-all">{new URL(normalizedTargetUrl!).hostname}</p>
                  </div>
                ) : (
                  <p className="text-center text-sm text-neutral-500">{isEn ? 'QR preview appears here' : 'QR önizlemesi burada görünür'}</p>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3 text-xs uppercase tracking-wide text-neutral-400">
            <span className="h-px flex-1 bg-neutral-200 dark:bg-neutral-700" />
            {isEn ? 'Bulk import' : 'Toplu içe aktarma'}
            <span className="h-px flex-1 bg-neutral-200 dark:bg-neutral-700" />
          </div>

          <label className="block">
            <span className="block text-sm font-medium mb-2">Excel / CSV</span>
            <input
              type="file"
              accept=".xlsx,.xls,.csv"
              onChange={(event) => { setFile(event.target.files?.[0] || null); setPreview(null); }}
              className="w-full rounded-lg border border-neutral-300 dark:border-neutral-600 px-3 py-2 file:mr-4 file:rounded file:border-0 file:bg-[#990000] file:px-3 file:py-2 file:text-white"
            />
          </label>

          <div className="rounded-lg bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 p-4 text-sm">
            <div className="flex items-center gap-2 font-medium mb-1"><ShieldCheck className="w-4 h-4" />{isEn ? 'Required columns' : 'Gerekli sütunlar'}</div>
            <p>{isEn ? 'Certificate Number, QR Link; optional QR Label.' : 'Sertifika No, QR Bağlantısı; isteğe bağlı QR Açıklaması.'}</p>
          </div>

          <button
            type="button"
            onClick={createPreview}
            disabled={loading || applying}
            className="inline-flex items-center px-4 py-2 rounded-lg bg-[#990000] hover:bg-[#7d0000] text-white disabled:opacity-50"
          >
            {loading ? <RefreshCw className="w-4 h-4 mr-2 animate-spin" /> : <FileSpreadsheet className="w-4 h-4 mr-2" />}
            {isEn ? 'Create read-only preview' : 'Salt-okunur önizleme oluştur'}
          </button>
        </div>

        {error && <div className="mt-5 rounded-lg bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 p-4 text-red-700 dark:text-red-300">{error}</div>}
        {message && <div className="mt-5 rounded-lg bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 p-4 text-green-700 dark:text-green-300">{message}</div>}

        {preview && (
          <div className="mt-8 bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 rounded-xl overflow-hidden">
            <div className="p-5 border-b border-neutral-200 dark:border-neutral-700 flex flex-wrap justify-between gap-3">
              <div>
                <h2 className="font-semibold">{isEn ? 'Preview results' : 'Önizleme sonuçları'}</h2>
                <p className="text-sm text-neutral-500">{preview.summary.ready} {isEn ? 'ready' : 'hazır'} · {preview.summary.unchanged} {isEn ? 'unchanged' : 'aynı'} · {preview.summary.notFound} {isEn ? 'not found' : 'bulunamadı'}</p>
              </div>
              <button
                type="button"
                onClick={applyUpdates}
                disabled={applying || readyRows.length === 0 || preview.summary.notFound > 0}
                className="inline-flex items-center px-4 py-2 rounded-lg bg-green-700 hover:bg-green-800 text-white disabled:opacity-50"
                title={preview.summary.notFound > 0 ? (isEn ? 'Resolve unmatched rows first' : 'Önce eşleşmeyen satırları düzeltin') : ''}
              >
                {applying && <RefreshCw className="w-4 h-4 mr-2 animate-spin" />}
                {isEn ? `Apply ${readyRows.length} updates` : `${readyRows.length} güncellemeyi uygula`}
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead className="bg-neutral-50 dark:bg-neutral-900/50 text-left">
                  <tr><th className="p-3">{isEn ? 'Status' : 'Durum'}</th><th className="p-3">{isEn ? 'Certificate' : 'Sertifika'}</th><th className="p-3">{isEn ? 'Recipient' : 'Kursiyer'}</th><th className="p-3">{isEn ? 'Target' : 'Hedef'}</th><th className="p-3">{isEn ? 'Label' : 'Açıklama'}</th></tr>
                </thead>
                <tbody>
                  {preview.rows.map((row, index) => (
                    <tr key={`${row.certificateNumber}-${index}`} className="border-t border-neutral-200 dark:border-neutral-700">
                      <td className="p-3"><span className={`rounded-full px-2 py-1 text-xs ${row.status === 'ready' ? 'bg-green-100 text-green-800' : row.status === 'unchanged' ? 'bg-neutral-100 text-neutral-700' : 'bg-red-100 text-red-800'}`}>{row.status}</span></td>
                      <td className="p-3 font-mono text-xs">{row.certificateNumber}</td>
                      <td className="p-3">{row.fullName || '—'}</td>
                      <td className="p-3 max-w-sm break-all"><a href={row.targetUrl} target="_blank" rel="noreferrer" className="text-blue-600 hover:underline">{row.targetUrl}</a></td>
                      <td className="p-3">{row.label || (isEn ? 'Default label' : 'Varsayılan açıklama')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
