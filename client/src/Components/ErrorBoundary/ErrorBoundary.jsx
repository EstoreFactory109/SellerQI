import React, { Component } from 'react';
import { AlertTriangle, RefreshCw, Home } from 'lucide-react';

class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { 
      hasError: false, 
      error: null, 
      errorInfo: null,
      retryCount: 0 
    };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true };
  }

  static getDerivedStateFromProps(props, state) {
    if (props.resetKey !== undefined && state._prevResetKey !== props.resetKey && state.hasError) {
      return { hasError: false, error: null, errorInfo: null, _prevResetKey: props.resetKey };
    }
    if (props.resetKey !== undefined && state._prevResetKey !== props.resetKey) {
      return { _prevResetKey: props.resetKey };
    }
    return null;
  }

  componentDidCatch(error, errorInfo) {
    console.error('ErrorBoundary caught an error:', error, errorInfo);
    
    this.setState({
      error: error,
      errorInfo: errorInfo
    });

    if (this.props.onError) {
      this.props.onError(error, errorInfo);
    }
  }

  handleRetry = () => {
    this.setState(prevState => ({
      hasError: false,
      error: null,
      errorInfo: null,
      retryCount: prevState.retryCount + 1
    }));
  };

  handleGoHome = () => {
    if (this.props.onGoHome) {
      this.props.onGoHome();
    } else {
      window.location.href = '/seller-central-checker/dashboard';
    }
  };

  render() {
    if (this.state.hasError) {
      // Custom fallback UI
      if (this.props.fallback) {
        return this.props.fallback;
      }

      // Default fallback UI
      return (
        <div className="min-h-[360px] flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-[#151922] rounded-xl shadow-lg border border-[#2E3542] p-8 text-center">
            <div className="w-16 h-16 bg-[#E5484D]/15 rounded-full flex items-center justify-center mx-auto mb-4">
              <AlertTriangle className="w-8 h-8 text-[#F2686C]" />
            </div>
            
            <h3 className="text-lg font-semibold text-[#F8FAFC] mb-2">
              {this.props.title || 'Something went wrong'}
            </h3>
            
            <p className="text-[#9AA4B2] mb-6">
              {this.props.message || 'We encountered an issue loading this section. This might be due to missing data or a temporary error.'}
            </p>

            {/* Show error details in development */}
            {process.env.NODE_ENV === 'development' && this.state.error && (
              <div className="bg-[#E5484D]/10 border border-[#E5484D]/30 rounded-lg p-4 mb-6 text-left">
                <h4 className="text-sm font-medium text-[#F2686C] mb-2">Error Details:</h4>
                <pre className="text-xs text-[#F2686C] overflow-auto">
                  {this.state.error.toString()}
                </pre>
              </div>
            )}

            <div className="flex flex-col sm:flex-row gap-3 justify-center">
              {this.state.retryCount < 3 && (
                <button
                  onClick={this.handleRetry}
                  className="flex items-center justify-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
                >
                  <RefreshCw className="w-4 h-4" />
                  Try Again
                </button>
              )}
              
              <button
                onClick={this.handleGoHome}
                className="flex items-center justify-center gap-2 px-4 py-2 bg-gray-600 text-white rounded-lg hover:bg-gray-700 transition-colors"
              >
                <Home className="w-4 h-4" />
                Go to Dashboard
              </button>
            </div>

            {this.state.retryCount >= 3 && (
              <p className="text-sm text-[#9AA4B2] mt-4">
                If this issue persists, please contact support.
              </p>
            )}
          </div>
        </div>
      );
    }

    // Render children normally
    return this.props.children;
  }
}

// Higher-order component for easier usage
export const withErrorBoundary = (Component, errorBoundaryProps = {}) => {
  return function WrappedComponent(props) {
    return (
      <ErrorBoundary {...errorBoundaryProps}>
        <Component {...props} />
      </ErrorBoundary>
    );
  };
};

// Hook for functional components to trigger error boundary
export const useErrorHandler = () => {
  return (error, errorInfo) => {
    console.error('Error caught by error handler:', error, errorInfo);
    // This will trigger the error boundary
    throw error;
  };
};

export default ErrorBoundary; 