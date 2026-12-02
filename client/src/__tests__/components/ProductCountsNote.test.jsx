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
  it('says the listing count too when it differs (the Your Products page counts listings)', () => {
    render(<ProductCountsNote total={51} listings={52} sold={28} />);
    expect(screen.getByTestId('product-counts-note')).toHaveTextContent('51 products (52 listings) in this marketplace · 28 sold in this period');
  });
  it('no listing count when it is the same number', () => {
    render(<ProductCountsNote total={9} listings={9} sold={4} />);
    expect(screen.getByTestId('product-counts-note')).not.toHaveTextContent('listing');
  });
  it('never says 0 products next to products that sold: the total is then unknown and left out', () => {
    render(<ProductCountsNote total={0} sold={4} />);
    expect(screen.getByTestId('product-counts-note')).toHaveTextContent('4 sold in this period');
    expect(screen.getByTestId('product-counts-note')).not.toHaveTextContent('0 products');
    expect(screen.getByTestId('product-counts-note')).not.toHaveTextContent('in this marketplace');
  });
  it('a total below the sold count is raised to it (sold products are products in the marketplace)', () => {
    render(<ProductCountsNote total={3} sold={5} />);
    expect(screen.getByTestId('product-counts-note')).toHaveTextContent('5 products in this marketplace · 5 sold in this period');
  });
  it('a real zero with nothing sold is still shown', () => {
    render(<ProductCountsNote total={0} sold={0} />);
    expect(screen.getByTestId('product-counts-note')).toHaveTextContent('0 products in this marketplace · 0 sold in this period');
  });
  it('nothing when neither number is known', () => {
    const { container } = render(<ProductCountsNote total={null} sold={undefined} />);
    expect(container).toBeEmptyDOMElement();
  });
});
