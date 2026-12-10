import React from 'react';
import { useParams } from 'react-router-dom';
import { isAsin } from '../../utils/asin.js';
import NotFound from '../Error/NotFound.jsx';

/**
 * The last route under /seller-central-checker is `:asin`, so every unknown address lands here.
 * A real ASIN opens the product page; anything else is "Page not found".
 */
const ProductRoute = ({ children, dashboardPath }) => {
  const { asin } = useParams();
  return isAsin(asin) ? children : <NotFound dashboardPath={dashboardPath} />;
};

export default ProductRoute;
