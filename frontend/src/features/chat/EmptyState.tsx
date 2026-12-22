/** Agent Chat empty chat hero. */

import { motion, useReducedMotion } from "framer-motion";

export function EmptyState() {
  const reduce = useReducedMotion();
  return (
    <motion.div
      className="empty empty-hero"
      initial={reduce ? false : { opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduce ? 0 : 0.4, ease: [0.22, 1, 0.36, 1] }}
    >
      <h2>Чем могу помочь?</h2>
    </motion.div>
  );
}
