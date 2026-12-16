import { Component, type ErrorInfo, type ReactNode } from 'react';

interface FirestoreErrorBoundaryProps {
  children: ReactNode;
}

interface FirestoreErrorBoundaryState {
  hasError: boolean;
  errorMessage: string | null;
}

export class FirestoreErrorBoundary extends Component<
  FirestoreErrorBoundaryProps,
  FirestoreErrorBoundaryState
> {
  constructor(props: FirestoreErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: null };
  }

  static getDerivedStateFromError(error: Error): FirestoreErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error.message || 'هەڵەیەکی چاوەڕواننەکراو ڕوویدا.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Rebin 4K ErrorBoundary caught error:', error, info);
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#09090B] text-[#F5F2EB] flex items-center justify-center p-6">
          <div className="w-full max-w-md rounded-2xl bg-[#14151A] border border-[#D4AF37]/35 p-6 space-y-4 text-center shadow-2xl">
            <h1 className="text-lg font-bold text-[#F5D061]">
              کێشەیەک لە پەیوەندی بە بنکەدراوە ڕوویدا
            </h1>
            <p className="text-sm text-[#A1A1AA] leading-relaxed">
              تکایە پەڕەکە نوێ بکەرەوە یان پەیوەندی ئینتەرنێتەکەت بپشکنە.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="w-full min-h-[44px] rounded-xl bg-[#D4AF37] text-[#09090B] font-bold text-sm hover:bg-[#F5D061] transition-colors"
            >
              نوێکردنەوەی پەڕە
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
