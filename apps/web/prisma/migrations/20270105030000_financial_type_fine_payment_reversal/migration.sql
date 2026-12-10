-- Finance Hardening Plan P6-02 (Part 3 §4.1; PR-24 reversal): the register type of a reversed library fine payment.
--
-- Adds the value LIBRARY_FINE_PAYMENT_REVERSAL to "FinancialTransactionType". It is alone in its own migration because
-- PostgreSQL does not let a new enum value be used in the transaction that adds it.
--
-- EXPAND ONLY: one enum value. The previous version of the application never writes it. It appears only on a register
-- row made when Finance reverses a library fine payment, which only the new version with finance.v2.fines on can do.
-- Safe to run twice. One transaction.

BEGIN;

ALTER TYPE "FinancialTransactionType" ADD VALUE IF NOT EXISTS 'LIBRARY_FINE_PAYMENT_REVERSAL';

COMMIT;
