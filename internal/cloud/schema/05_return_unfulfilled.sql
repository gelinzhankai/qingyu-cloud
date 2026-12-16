-- An approved application can fail during independent provisioning. Releasing
-- it should not allow stale review requests or undo a committed period.
DROP TRIGGER billing_order_transition;
CREATE TRIGGER billing_order_transition
BEFORE UPDATE OF status ON billing_orders
WHEN NOT ((OLD.status='pending' AND NEW.status IN ('approved','rejected','cancelled'))
       OR (OLD.status='approved' AND NEW.status='delivered')
       OR (OLD.status='approved' AND NEW.status='rejected'
           AND length(trim(NEW.note)) BETWEEN 2 AND 500
           AND NOT EXISTS (SELECT 1 FROM billing_periods WHERE order_id=OLD.id)))
BEGIN
    SELECT RAISE(ABORT, 'invalid order transition');
END;
