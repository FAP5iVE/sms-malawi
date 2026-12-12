// [P3-01] Release deferred fee income whose recognition date has come (PR-02). The work is in invoiceAccrualService;
// this file only names the job so the cron route and the daily-tasks run share one entry point.
export { dailyRevenueRecognitionJob } from '@/server/services/invoiceAccrualService'
