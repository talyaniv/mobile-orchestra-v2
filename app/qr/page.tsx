import QRCode from "qrcode";

const SITE_URL = "https://m.croptal.com";

export const metadata = { title: "Mobile Devices Orchestra — QR" };

export default async function QrPage() {
  const svg = await QRCode.toString(SITE_URL, { type: "svg", margin: 2 });

  return (
    <div className="qr-page">
      <div
        className="qr-code"
        role="img"
        aria-label={`QR code for ${SITE_URL}`}
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    </div>
  );
}
