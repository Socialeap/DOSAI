import type { ComponentProps } from 'react';

type JumpProps = Omit<ComponentProps<'button'>, 'onClick' | 'type'> & { readonly target: string };

export function WorkspaceJump({ target, className = 'workspace-link', ...props }: JumpProps) {
  return <button {...props} className={className} type="button" aria-controls={target} onClick={() => {
    // Keep the renderer at its exact trusted IPC URL while moving within the page.
    const heading = document.getElementById(target);
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: 'start' });
  }} />;
}
