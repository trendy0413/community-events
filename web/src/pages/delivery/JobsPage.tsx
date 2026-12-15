import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import type { Schemas } from '../../api/client';
import { useJobs, useJobStep } from '../../api/queries';
import { showProblem } from '../../components/notify';
import { EmptyState, LoadProblem, PageTitle } from '../../components/States';
import { proofStoreIds } from '../../demo/people';
import { money } from '../../lib/format';
import { OrderLines, OrderStatusBadge, Route } from './parts';

export function JobsPage() {
  const jobs = useJobs();
  // Proof runs are demo machinery; the proof page shows its own.
  const notProof = (job: Schemas['Job']) => !proofStoreIds.has(job.store.id);

  return (
    <div className="space-y-6">
      <PageTitle title="Driver jobs">
        <p className="max-w-md text-sm text-muted-foreground">
          Orders the store has confirmed. Take one, pick it up at the store, bring it to the jobsite.
        </p>
      </PageTitle>
      {jobs.isPending && <Skeleton className="h-48 rounded-xl" />}
      {jobs.isError && <LoadProblem error={jobs.error} action="work-jobs" />}
      {jobs.isSuccess && (
        <div className="space-y-8">
          <JobList
            title="Open jobs"
            empty="No open jobs right now."
            jobs={jobs.data.open.filter(notProof)}
            action={(job) => <StepButton job={job} step="driver" label="Take this job" done="The job is yours." />}
          />
          <JobList
            title="My jobs"
            empty="You have not taken a job yet."
            jobs={jobs.data.mine.filter(notProof)}
            action={(job) =>
              job.status === 'claimed' ? (
                <StepButton job={job} step="picked-up" label="Picked up at the store" done="On the way." />
              ) : job.status === 'picked_up' ? (
                <StepButton job={job} step="delivered" label="Delivered to the jobsite" done="Delivered." />
              ) : null
            }
          />
        </div>
      )}
    </div>
  );
}

function JobList({
  title,
  empty,
  jobs,
  action,
}: {
  title: string;
  empty: string;
  jobs: Schemas['Job'][];
  action: (job: Schemas['Job']) => React.ReactNode;
}) {
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
      {jobs.length === 0 ? (
        <EmptyState title={empty} />
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2">
          {jobs.map((job) => {
            const footer = action(job);
            return (
              <li key={job.id}>
                <Card className="h-full">
                  <CardHeader>
                    <div className="flex items-start justify-between gap-2">
                      <CardTitle className="text-base leading-snug">Fee {money(job.deliveryFeeCents)}</CardTitle>
                      <OrderStatusBadge status={job.status} driver={job.driver} />
                    </div>
                  </CardHeader>
                  <CardContent className="flex-1 space-y-3">
                    <OrderLines lines={job.lines} />
                    <Route from={job.store} to={job.jobsite} />
                  </CardContent>
                  {footer && <CardFooter>{footer}</CardFooter>}
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function StepButton({
  job,
  step,
  label,
  done,
}: {
  job: Schemas['Job'];
  step: 'driver' | 'picked-up' | 'delivered';
  label: string;
  done: string;
}) {
  const move = useJobStep(job.id);
  return (
    <Button
      className="w-full"
      variant={step === 'driver' ? 'default' : 'outline'}
      disabled={move.isPending}
      onClick={() => {
        move.mutate(step, {
          onSuccess: () => toast.success(done),
          onError: (error) => {
            showProblem(error, 'work-jobs');
          },
        });
      }}
    >
      {move.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
      {label}
    </Button>
  );
}
