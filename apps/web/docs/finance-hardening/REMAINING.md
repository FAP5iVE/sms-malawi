# Finance: what is left

Finance hardening is built and on `main`. This list holds only open items its own records name
([DECISIONS-FINAL](DECISIONS-FINAL.md) sections 4 and 5, CARRY-OVER). Read [parallel-delivery](../parallel-delivery/README.md).
Code **FIN**. Migration block `202709…`. Starts after step zero.

## Code to write

- [ ] **FIN-R1 Approver chooses the budget line of an ambiguous expense (I-214).** Today only the recorder can choose.
  Where: the expense approval service and your approval renderer (`components/approvals/renderers/fin.tsx`).
  Done when: an approval of an ambiguous expense asks for the line, the server refuses approval without it, and a test shows the chosen line is charged.
- [ ] **FIN-R2 Screen for supplier payment details (I-241).** The endpoints exist in `routes/procurement.ts` (list, add, approve, retire). Do not change them.
  Create `components/finances/SupplierPaymentDetails.tsx` with props `{ supplierId: string }`; the assets plan mounts it on the supplier screen.
  Done when: Finance can add and retire, a second permitted person approves, and account numbers are masked except where the API returns them in full.

## Not a task now

- I-728 goods-received accrual for assets: deferred by decision until assets are bought on credit often enough.
- The integration suite not shown green: step zero task A1 records and fixes the baseline.

## Waiting for a person (no code)

| Who | Question |
|---|---|
| Accountant | Fixed asset policy (I-715); stock valuation (I-733); PAYE bands and due date; pension settings |
| Lawyer | Recovering library fines from salary |
| Owner | Database restore window; independent backup |
