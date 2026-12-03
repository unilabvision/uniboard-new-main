import {
  FileText,
  PlusCircle,
  Home,
  Settings,
  Shield,
  Send,
  QrCode,
} from 'lucide-react';

export const certificatesSidebarContent = {
  tr: {
    title: 'Sertifika Yönetimi',
    items: [
      { name: 'Ana Sayfa', href: '/', icon: Home, capability: 'home' },
      { name: 'Gönderilecekler', href: '/issuance', icon: Send, capability: 'issuance' },
      { name: 'Yeni Sertifika', href: '/create', icon: PlusCircle, capability: 'create' },
      { name: 'Şablonlar', href: '/templates', icon: FileText, capability: 'templates' },
      { name: 'QR Bağlantıları', href: '/qr-links', icon: QrCode, capability: 'qr_links' },
      { name: 'Organizasyon Ayarları', href: '/settings', icon: Settings, capability: 'settings' },
      { name: 'Yetkilendirme', href: '/access', icon: Shield, capability: 'access' },
    ],
  },
  en: {
    title: 'Certificate Management',
    items: [
      { name: 'Home', href: '/', icon: Home, capability: 'home' },
      { name: 'To Issue', href: '/issuance', icon: Send, capability: 'issuance' },
      { name: 'New Certificate', href: '/create', icon: PlusCircle, capability: 'create' },
      { name: 'Templates', href: '/templates', icon: FileText, capability: 'templates' },
      { name: 'QR Links', href: '/qr-links', icon: QrCode, capability: 'qr_links' },
      { name: 'Organization Settings', href: '/settings', icon: Settings, capability: 'settings' },
      { name: 'Access Control', href: '/access', icon: Shield, capability: 'access' },
    ],
  },
};
