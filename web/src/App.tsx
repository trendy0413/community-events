import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { AppShell } from './components/AppShell';
import { AdminPage } from './pages/AdminPage';
import { JobsPage } from './pages/delivery/JobsPage';
import { MyOrdersPage } from './pages/delivery/MyOrdersPage';
import { OrderPage } from './pages/delivery/OrderPage';
import { StorePage } from './pages/delivery/StorePage';
import { NotFoundPage } from './pages/NotFoundPage';
import { StartPage } from './pages/StartPage';
import { ProofPage } from './proof/ProofPage';

const queryClient = new QueryClient({
  defaultOptions: {
    // Stock and order steps change while the page is open; refetch when the visitor comes back.
    queries: { staleTime: 5_000, refetchOnWindowFocus: true },
  },
});

const router = createBrowserRouter([
  {
    element: <AppShell />,
    children: [
      { path: '/', element: <StartPage /> },
      { path: '/order', element: <OrderPage /> },
      { path: '/orders', element: <MyOrdersPage /> },
      { path: '/store', element: <StorePage /> },
      { path: '/jobs', element: <JobsPage /> },
      { path: '/admin', element: <AdminPage /> },
      { path: '/proof', element: <ProofPage /> },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
]);

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router} />
        {/* The app has light colors only; sonner would otherwise follow a dark OS setting. */}
        <Toaster position="top-center" theme="light" />
      </TooltipProvider>
    </QueryClientProvider>
  );
}
