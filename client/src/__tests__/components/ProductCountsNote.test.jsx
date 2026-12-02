import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import ProductCountsNote from '../../Components/Costs/ProductCountsNote.jsx';

describe('ProductCountsNote', () => {
  it('says the total and the number that sold in the period', () => {
    render(<ProductCountsNote total={36} sold={29} />);
    expect(screen.getByTestId('product-counts-note')).toHaveTextContent('36 products in this marketplace · 29 sold in this period');
  });
  it('singular, and the sold part is left out until it is known', () => {
    render(<ProductCountsNote total={1} sold={null} />);
    expect(screen.getByTestId('product-counts-note')).toHaveTextContent('1 product in this marketplace');
    expect(screen.getByTestId('product-counts-note')).not.toHaveTextContent('sold');
  });
  it('nothing when neither number is known', () => {
    const { container } = render(<ProductCountsNote total={null} sold={undefined} />);
    expect(container).toBeEmptyDOMElement();
  });
});
