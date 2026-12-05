const SOCIAL_LINKS = [
  { name: "youtube", href: "https://www.youtube.com/channel/UCdtCA5iCwvunMBgNYWLOjDw" },
  { name: "facebook", href: "https://www.facebook.com/croptal" },
  { name: "instagram", href: "https://www.instagram.com/croptalmusic" },
  { name: "soundcloud", href: "https://soundcloud.com/croptal" },
];

export default function Thanks({ show }: { show: boolean }) {
  if (!show) return null;

  return (
    <div>
      <div className="thanks">
        <div dir="rtl">תודה רבה!</div>
        <div>Thanks!</div>
        <div>⬇</div>
      </div>
      <ul className="social">
        {SOCIAL_LINKS.map(({ name, href }) => (
          <li key={name}>
            <a href={href} target="_blank" rel="noreferrer">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/social/${name}.svg`} alt={`${name}-logo`} />
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
