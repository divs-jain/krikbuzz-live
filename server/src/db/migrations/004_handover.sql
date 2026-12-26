-- Handover: a newly started server asks the current leader to hand over the simulator.
-- The leader sees the request in the reply to its next ball save and hands the lease over.
ALTER TABLE simulator_leases
  ADD COLUMN handover_to           TEXT,         -- the server that asked
  ADD COLUMN handover_requested_at TIMESTAMPTZ;  -- when it asked (requests expire after 30 s)
