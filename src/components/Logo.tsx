import { useState } from 'react';
import { Link } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { Sparkles } from 'lucide-react';

interface LogoProps {
  className?: string;
  showText?: boolean;
  size?: 'sm' | 'md' | 'lg' | 'header';
}

export function Logo({ className, showText = true, size = 'md' }: LogoProps) {
  const [imageError, setImageError] = useState(false);

  const sizeClasses = {
    sm: 'h-6 sm:h-8',
    md: 'h-8 sm:h-10',
    lg: 'h-12 sm:h-14',
    // Fits inside the header bar (88/96/104px, see --header-h) with 8px to
    // spare. The wordmark is an opaque, tightly cropped image, so unlike the
    // old transparent square logo it must not spill past the header.
    header: 'h-[72px] sm:h-[80px] md:h-[88px]',
  };

  // Try multiple possible file formats
  const logoPaths = ['/gratefullogo.png', '/logo.png', '/logo.svg', '/logo.webp'];
  const [currentPathIndex, setCurrentPathIndex] = useState(0);

  const handleImageError = () => {
    if (currentPathIndex < logoPaths.length - 1) {
      setCurrentPathIndex(currentPathIndex + 1);
    } else {
      setImageError(true);
    }
  };

  if (imageError) {
    // Fallback to icon if image doesn't exist
    return (
      <Link to="/?tab=calendar" className={cn('flex items-center gap-2', className)}>
        <div className={cn(
          'p-2 rounded-xl bg-gradient-to-br from-amber-500 to-orange-600 shadow-lg flex-shrink-0',
          size === 'sm' && 'p-1.5',
          size === 'lg' && 'p-3'
        )}>
          <Sparkles className={cn(
            'text-white',
            size === 'sm' && 'h-4 w-4',
            size === 'md' && 'h-5 w-5',
            size === 'lg' && 'h-6 w-6'
          )} />
        </div>
        {showText && (
          <span className="text-lg sm:text-xl font-semibold text-foreground hidden sm:inline-block">
            GratefulDay
          </span>
        )}
      </Link>
    );
  }

  return (
    <Link
      to="/?tab=calendar"
      className={cn(
        'flex items-center',
        // The header logo is intentionally taller than the header bar. Pin the
        // clickable box to the header height and re-enable pointer events here
        // (the brand wrapper disables them) so the part of the logo that spills
        // below the header can't steal clicks from the content beneath it.
        size === 'header' && 'h-[88px] sm:h-[96px] md:h-[104px] pointer-events-auto',
        className
      )}
    >
      <img
        src={logoPaths[currentPathIndex]}
        alt="GratefulDay"
        className={cn(
          'w-auto object-contain',
          sizeClasses[size],
          // The overflowing image must never intercept clicks meant for the
          // content below the header (e.g. the community sub-tabs).
          size === 'header' && 'pointer-events-none rounded-md'
        )}
        onError={handleImageError}
      />
      {showText && (
        <span className={cn(
          'font-semibold text-foreground hidden sm:inline-block',
          size === 'header' ? 'text-xl sm:text-2xl ml-3 sm:ml-4' : 'text-lg sm:text-xl ml-2 sm:ml-3'
        )}>
          GratefulDay
        </span>
      )}
    </Link>
  );
}

