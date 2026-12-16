import React, { useState } from 'react';

interface UserAvatarProps {
  src?: string | null;
  name?: string | null;
  alt?: string;
  className?: string;
  imgClassName?: string;
  fallbackClassName?: string;
  fallback?: React.ReactNode;
}

export function getInitials(name?: string | null): string {
  const clean = (name || '').trim();
  if (!clean) return 'U';
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return clean[0].toUpperCase();
}

/**
 * Resilient avatar image with `referrerPolicy="no-referrer"` (prevents Google
 * Photos 403/429 hotlink blocks) and automatic clean initials fallback on error.
 */
export const UserAvatar: React.FC<UserAvatarProps> = ({
  src,
  name,
  alt,
  className = 'w-9 h-9 rounded-full',
  imgClassName = 'w-full h-full object-cover',
  fallbackClassName = 'bg-emerald-600 text-white font-bold text-sm',
  fallback,
}) => {
  const cleanSrc = typeof src === 'string' ? src.trim() : '';
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImage = Boolean(cleanSrc) && failedSrc !== cleanSrc;

  if (showImage) {
    return (
      <div className={`overflow-hidden shrink-0 ${className}`}>
        <img
          src={cleanSrc}
          alt={alt || name || 'User avatar'}
          referrerPolicy="no-referrer"
          loading="lazy"
          decoding="async"
          onError={() => setFailedSrc(cleanSrc)}
          className={imgClassName}
        />
      </div>
    );
  }

  return (
    <div
      className={`flex items-center justify-center shrink-0 select-none ${fallbackClassName} ${className}`}
      aria-label={alt || name || 'User avatar'}
    >
      {fallback ?? getInitials(name)}
    </div>
  );
};
