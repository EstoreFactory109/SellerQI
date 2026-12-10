/**
 * The Total Sales card on Profitability: Organic Sales and PPC Sales are always shown inside the card,
 * under the number, with no click needed.
 */
import { render, screen } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import MetricCard from '../../Components/ProfitibilityDashboard/MetricCard.jsx';

const breakdown = [
  { label: 'Organic Sales', amount: 21000 },
  { label: 'PPC Sales', amount: 9100 },
];

describe('MetricCard inline breakdown', () => {
  it('shows the parts inside the card under the value', () => {
    const { container } = render(
      <MetricCard label="Total Sales" value="$30,100.00" icon="dollar-sign" currency="$" isExpandable inlineBreakdown breakdown={breakdown} />
    );
    const panel = screen.getByTestId('metric-breakdown');
    expect(container.contains(panel)).toBe(true);
    expect(panel).toHaveTextContent('Organic Sales');
    expect(panel).toHaveTextContent('$21,000.00');
    expect(panel).toHaveTextContent('PPC Sales');
    expect(panel).toHaveTextContent('$9,100.00');
  });

  it('shows no parts when there is no finance data behind the card', () => {
    render(<MetricCard label="Total Sales" value="—" icon="dollar-sign" noData inlineBreakdown breakdown={breakdown} />);
    expect(screen.queryByTestId('metric-breakdown')).not.toBeInTheDocument();
  });
});
