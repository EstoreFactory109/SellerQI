import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import ProductCountsNote from '../../Components/Costs/ProductCountsNote.jsx';

describe('ProductCountsNote', () => {
  // Basecamp, 8 Dec: Your Products said "26 sold in 7 Nov – 6 Dec" with 1–6 Dec picked at the top.
  it('says a fixed period is not the dates picked at the top', () => {
    render(<ProductCountsNote total={40} sold={26} period="7 Nov – 6 Dec" fixedPeriod />);
    expect(screen.getByTestId('product-counts-note')).toHaveTextContent('26 sold in 7 Nov – 6 Dec (default period, not the dates picked at the top)');
  });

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
  it('a total below the sold count is shown as it is, never raised to the sold count', () => {
    render(<ProductCountsNote total={53} sold={69} />);
    expect(screen.getByTestId('product-counts-note')).toHaveTextContent('53 products in your listings · 69 sold in this period');
    expect(screen.getByTestId('product-counts-note')).not.toHaveTextContent('69 products');
  });
  it('a real zero with nothing sold is still shown', () => {
    render(<ProductCountsNote total={0} sold={0} />);
    expect(screen.getByTestId('product-counts-note')).toHaveTextContent('0 products in this marketplace · 0 sold in this period');
  });
  it('nothing when neither number is known', () => {
    const { container } = render(<ProductCountsNote total={null} sold={undefined} />);
    expect(container).toBeEmptyDOMElement();
  });
  it('names the period next to the sold count', () => {
    render(<ProductCountsNote total={81} sold={69} period="3 Nov – 2 Dec" />);
    expect(screen.getByTestId('product-counts-note')).toHaveTextContent('81 products in this marketplace · 69 sold in 3 Nov – 2 Dec');
  });
  it('says how many sold products are not in the listings, only when sold is above the list', () => {
    render(<ProductCountsNote total={53} sold={69} period="3 Nov – 2 Dec" notListed={24} />);
    expect(screen.getByTestId('product-counts-note')).toHaveTextContent('53 products in your listings · 69 sold in 3 Nov – 2 Dec (24 not in your listings)');
  });
  it('no not-listed hint when the list covers what sold', () => {
    render(<ProductCountsNote total={81} sold={69} notListed={0} />);
    expect(screen.getByTestId('product-counts-note')).not.toHaveTextContent('not in your listings');
  });
});
