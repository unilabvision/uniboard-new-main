export const MAX_QR_URL_LENGTH = 2048;
export const MAX_QR_LABEL_LENGTH = 120;

export type CertificateQrLinkInput = {
  certificateNumber: string;
  targetUrl: string;
  label: string;
};

export function normalizeCertificateQrUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw || raw.length > MAX_QR_URL_LENGTH || /[\u0000-\u001f\u007f]/.test(raw)) {
    return null;
  }

  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) {
      return null;
    }
    parsed.hostname = parsed.hostname.toLowerCase();
    if (parsed.port === '443') parsed.port = '';
    return parsed.toString();
  } catch {
    return null;
  }
}

export function normalizeCertificateQrLabel(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, MAX_QR_LABEL_LENGTH) : '';
}

function normalizeHeader(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLocaleLowerCase('tr-TR')
    .replace(/[._-]+/g, ' ')
    .replace(/\s+/g, ' ');
}

const CERTIFICATE_NUMBER_HEADERS = [
  'sertifika no',
  'sertifika numarası',
  'sertifika numarasi',
  'certificate no',
  'certificate number',
  'certificatenumber',
];
const QR_URL_HEADERS = [
  'qr bağlantısı',
  'qr baglantisi',
  'qr link',
  'qr url',
  'bağlantı',
  'baglanti',
  'link',
  'url',
  'github',
  'github url',
  'repo',
  'repository',
];
const QR_LABEL_HEADERS = [
  'qr açıklaması',
  'qr aciklamasi',
  'qr etiketi',
  'qr label',
  'link açıklaması',
  'link aciklamasi',
];

function findHeaderIndex(headers: unknown[], aliases: string[]): number {
  const normalizedAliases = new Set(aliases.map(normalizeHeader));
  return headers.findIndex((header) => normalizedAliases.has(normalizeHeader(header)));
}

export function parseCertificateQrRows(rows: unknown[][]): {
  rows: CertificateQrLinkInput[];
  errors: string[];
} {
  if (rows.length < 2) return { rows: [], errors: ['Dosyada başlık ve veri satırı bulunmalıdır.'] };

  const headers = rows[0] || [];
  const certificateNumberIndex = findHeaderIndex(headers, CERTIFICATE_NUMBER_HEADERS);
  const targetUrlIndex = findHeaderIndex(headers, QR_URL_HEADERS);
  const labelIndex = findHeaderIndex(headers, QR_LABEL_HEADERS);
  const errors: string[] = [];
  if (certificateNumberIndex < 0) errors.push('Sertifika No sütunu bulunamadı.');
  if (targetUrlIndex < 0) errors.push('QR Bağlantısı sütunu bulunamadı.');
  if (errors.length) return { rows: [], errors };

  const parsedRows: CertificateQrLinkInput[] = [];
  for (let index = 1; index < rows.length; index += 1) {
    const row = rows[index] || [];
    if (row.every((cell) => String(cell ?? '').trim() === '')) continue;
    const certificateNumber = String(row[certificateNumberIndex] ?? '').trim();
    const targetUrl = normalizeCertificateQrUrl(row[targetUrlIndex]);
    const label = normalizeCertificateQrLabel(labelIndex >= 0 ? row[labelIndex] : '');
    if (!certificateNumber) {
      errors.push(`${index + 1}. satırda sertifika numarası boş.`);
      continue;
    }
    if (!targetUrl) {
      errors.push(`${index + 1}. satırda güvenli bir HTTPS bağlantısı bulunamadı.`);
      continue;
    }
    parsedRows.push({ certificateNumber, targetUrl, label });
  }

  const duplicates = parsedRows
    .map((row) => row.certificateNumber)
    .filter((number, index, all) => all.indexOf(number) !== index);
  if (duplicates.length) {
    errors.push(`Tekrarlanan sertifika numaraları: ${[...new Set(duplicates)].join(', ')}`);
  }
  return { rows: duplicates.length ? [] : parsedRows, errors };
}
