import type { Notification, Role } from '@/types/database';

/**
 * Where tapping a notification should land, by who is reading it.
 *
 * A "new order" notification means different things per role: the supplier
 * needs the order they have to fulfil, the admin the back-office order list.
 * Everything else about an order (status updates) belongs to the buyer.
 */
export function notificationHref(notification: Notification, role: Role | null): string | null {
  const payload = (notification.payload ?? {}) as {
    order_id?: string;
    product_id?: string;
    room_id?: string;
  };

  // A chat message opens its conversation.
  if (payload.room_id) return `/chat/${payload.room_id}`;
  if (notification.type === 'new_message') return '/chat';

  if (payload.order_id) {
    if (notification.type === 'new_order' || notification.type === 'payout') {
      if (role === 'supplier') return `/supplier/orders/${payload.order_id}`;
      if (role === 'admin') return '/admin/orders';
    }
    return '/orders';
  }

  if (payload.product_id) return `/product/${payload.product_id}`;
  return null;
}
