import { useEffect, useState, type ReactNode } from 'react';

interface Props {
  src: string | null | undefined;
  /** What stands in for the picture: the member's initials. */
  children: ReactNode;
  /** In a list: read when it comes near the screen. */
  lazy?: boolean;
  onResult?: (shown: boolean) => void;
}

/** A member's picture, or their initials while there is none that can be shown. */
export function AvatarPicture(p: Props) {
  // What became of one address says nothing about the next.
  return p.src ? <Picture key={p.src} {...p} /> : p.children;
}

function Picture({ src, children, lazy, onResult }: Props) {
  const [fails, setFails] = useState(0);
  const [hidden, setHidden] = useState(false);
  // It may only have been unreachable for the moment: tried again after 1, 2, 4 and 8 minutes, then left alone.
  useEffect(() => {
    if (!hidden || fails > 4) return;
    const timer = setTimeout(() => setHidden(false), 30_000 * 2 ** fails);
    return () => clearTimeout(timer);
  }, [hidden, fails]);
  if (hidden) return children;
  return (
    <img
      src={src!}
      alt=""
      className="size-full object-cover"
      referrerPolicy="no-referrer"
      loading={lazy ? 'lazy' : undefined}
      onLoad={() => onResult?.(true)}
      onError={() => {
        setFails(fails + 1);
        setHidden(true);
        onResult?.(false);
      }}
    />
  );
}
