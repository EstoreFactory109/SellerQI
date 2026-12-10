/**
 * The "Your Growth Team" group in the sidebar, drawn as an ordinary group row. Pinned: it shows its
 * label (the caption is its tooltip), opens and closes its pages from one button that reports aria-expanded, and keeps the
 * pages out of the page while closed.
 */
import { render, screen, fireEvent } from '@testing-library/react';
import { useState } from 'react';
import { describe, it, expect } from 'vitest';
import { Users } from 'lucide-react';
import FeaturedNavGroup from '../../Components/Navigation/FeaturedNavGroup.jsx';

const Harness = (props) => {
  const [open, setOpen] = useState(false);
  return (
    <FeaturedNavGroup icon={Users} label="Your Growth Team" caption="eStore Factory team" open={open} onToggle={() => setOpen(!open)} {...props}>
      <a href="/status">Status</a>
    </FeaturedNavGroup>
  );
};

describe('FeaturedNavGroup', () => {
  it('shows its label (caption as the tooltip), with the pages hidden until opened', () => {
    render(<Harness />);
    expect(screen.getByText('Your Growth Team')).toBeInTheDocument();
    expect(screen.getByTitle('eStore Factory team')).toBeInTheDocument();
    const toggle = screen.getByRole('button', { name: /Your Growth Team/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('link', { name: 'Status' })).not.toBeInTheDocument();
  });

  it('opens its pages, and closes them again', async () => {
    render(<Harness />);
    const toggle = screen.getByRole('button', { name: /Your Growth Team/ });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(await screen.findByRole('link', { name: 'Status' })).toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  it('an optional badge shows when given', () => {
    render(<Harness badge="ESF" />);
    expect(screen.getByText('ESF')).toBeInTheDocument();
  });
});
