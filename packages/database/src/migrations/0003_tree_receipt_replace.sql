ALTER TABLE "tree_edit_receipts" DROP CONSTRAINT "tree_edit_receipts_op_valid";--> statement-breakpoint
ALTER TABLE "tree_edit_receipts" ADD CONSTRAINT "tree_edit_receipts_op_valid" CHECK ("tree_edit_receipts"."op" IN ('create','move','delete','restore','replace'));
