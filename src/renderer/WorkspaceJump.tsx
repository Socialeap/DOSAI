import type { ComponentProps } from 'react';

type JumpProps = Omit<ComponentProps<'button'>, 'onClick' | 'type'> & {
  readonly target: string;
  readonly beforeJump?: () => void;
};

export function WorkspaceJump({ target, beforeJump, className = 'workspace-link', ...props }: JumpProps) {
  return <button {...props} className={className} type="button" aria-controls={target} onClick={() => {
    // Keep the renderer at its exact trusted IPC URL while moving within the page.
    beforeJump?.();
    const destination = document.getElementById(target);
    destination?.focus({ preventScroll: true });
    destination?.scrollIntoView({ block: 'start' });
  }} />;
}
