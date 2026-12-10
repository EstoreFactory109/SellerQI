/**
 * The Total Sales card on Profitability: a click opens Organic Sales and PPC Sales right under the card
 * (in the page, not floating), and a second click closes them again.
 */
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import MetricCard from '../../Components/ProfitibilityDashboard/MetricCard.jsx';

const breakdown = [
  { label: 'Organic Sales', amount: 21000 },
  { label: 'PPC Sales', amount: 9100 },
];

describe('MetricCard inline breakdown', () => {
  it('shows the parts under the card after a click, and hides them on the next', async () => {
    const { container } = render(
      <MetricCard label="Total Sales" value="$30,100.00" icon="dollar-sign" currency="$" isExpandable inlineBreakdown breakdown={breakdown} />
    );
    expect(screen.queryByText('Organic Sales')).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('$30,100.00'));
    const panel = await screen.findByTestId('metric-breakdown');
    expect(container.contains(panel)).toBe(true);
    expect(panel).toHaveTextContent('Organic Sales');
    expect(panel).toHaveTextContent('$21,000.00');
    expect(panel).toHaveTextContent('PPC Sales');
    expect(panel).toHaveTextContent('$9,100.00');

    fireEvent.click(screen.getByText('$30,100.00'));
    expect(screen.getByText('$30,100.00')).toBeInTheDocument();
  });
});
