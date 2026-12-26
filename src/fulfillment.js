// A supplier order with no active supplier state uses the regular manual workflow.
// Keep supplier identity and cost on the order for its transaction history.
export const isManualOrder = order => order.delivery_mode === 'manual' && (!order.supplier_id || order.supplier_state === null);
