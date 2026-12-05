const SHARE_URL = "https://linktr.ee/pantambeat";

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
        <li>
          <a className="share-link" href={SHARE_URL} target="_blank" rel="noreferrer">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/social/share.svg" alt="" />
            <div className="share-caption">
              <span dir="rtl">שתפו</span> / share
            </div>
          </a>
        </li>
      </ul>
    </div>
  );
}
