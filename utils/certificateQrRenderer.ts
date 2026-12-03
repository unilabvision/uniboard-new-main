import QRCode from 'qrcode';
import {
  calculatePosition,
  type CertificateRenderData,
  type TemplateDesignSettings,
} from './certificateCanvasRenderer';
import { normalizeCertificateQrUrl } from '@/app/lib/certificates/qrLinks';

export async function drawCertificateQrCode(
  ctx: CanvasRenderingContext2D,
  data: CertificateRenderData,
  settings: TemplateDesignSettings,
  canvasWidth: number,
  canvasHeight: number
): Promise<void> {
  const targetUrl = normalizeCertificateQrUrl(data.qr_target_url);
  const config = settings.layout.qr_code_position;
  const position = calculatePosition(config, canvasWidth, canvasHeight);
  if (!targetUrl || !position || config.enabled === false) return;

  const sizePercent = Math.min(24, Math.max(6, config.size || 10));
  const size = Math.round((canvasWidth * sizePercent) / 100);
  const qrCanvas = document.createElement('canvas');
  await QRCode.toCanvas(qrCanvas, targetUrl, {
    errorCorrectionLevel: 'M',
    margin: 1,
    width: size,
    color: { dark: '#111111', light: '#ffffff' },
  });

  const left = Math.round(position.x - size / 2);
  const top = Math.round(position.y - size / 2);
  const padding = Math.max(4, Math.round(size * 0.04));
  ctx.save();
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(left - padding, top - padding, size + padding * 2, size + padding * 2);
  ctx.drawImage(qrCanvas, left, top, size, size);

  const label = String(
    data.qr_scan_text ||
      (data.language === 'en' ? 'Scan to view the link' : 'Bağlantıyı görüntülemek için tarayın')
  ).trim();
  const hostname = new URL(targetUrl).hostname.replace(/^www\./, '');
  const fontSize = Math.max(12, Math.round(canvasWidth * 0.009));
  ctx.fillStyle = '#333333';
  ctx.font = `600 ${fontSize}px system-ui, -apple-system, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  if (config.show_label !== false && label) {
    ctx.fillText(label, position.x, top + size + padding * 2, size * 1.8);
  }
  if (config.show_hostname !== false) {
    ctx.fillStyle = '#666666';
    ctx.font = `500 ${Math.max(10, Math.round(fontSize * 0.82))}px system-ui, -apple-system, sans-serif`;
    ctx.fillText(
      hostname,
      position.x,
      top + size + padding * 2 + (config.show_label !== false && label ? fontSize * 1.35 : 0),
      size * 1.8
    );
  }
  ctx.restore();
}
