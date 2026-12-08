import Link from 'next/link';
import type { ComponentProps, ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

/** Where the tooltip sits: `bottom` for headers near the top edge, `end` for buttons at the right edge. */
type TipPlacement = { tipSide?: 'bottom'; tipAlign?: 'end' };
type Common = TipPlacement & { icon: IconName; label: string; iconSize?: number; children?: ReactNode };

function tipProps({ label, tipSide, tipAlign }: Common, className = 'btn-ghost min-h-9 px-2') {
  // aria-label and the tooltip are the same string, so what sighted and screen-reader users get matches.
  return { 'aria-label': label, 'data-tip': label, 'data-tip-side': tipSide, 'data-tip-align': tipAlign, className: `tip ${className}` };
}

/** An icon-only button whose label shows as a tooltip on hover, keyboard focus and long-press. */
export function IconButton({ icon, label, iconSize = 18, tipSide, tipAlign, className, children, ...rest }: Common & Omit<ComponentProps<'button'>, 'children'>) {
  return (
    <button type="button" {...rest} {...tipProps({ icon, label, tipSide, tipAlign }, className)}>
      <Icon name={icon} size={iconSize} />
      {children}
    </button>
  );
}

/** The same, as a link. */
export function IconLink({ icon, label, iconSize = 18, tipSide, tipAlign, className, children, ...rest }: Common & Omit<ComponentProps<typeof Link>, 'children'>) {
  return (
    <Link {...rest} {...tipProps({ icon, label, tipSide, tipAlign }, className)}>
      <Icon name={icon} size={iconSize} />
      {children}
    </Link>
  );
}
