-- Weekly routines (e.g. personal trainer Tue and Thu 6-7): an event with repeat=weekly repeats on `days` until `until`.
ALTER TABLE events ADD COLUMN repeat TEXT;
ALTER TABLE events ADD COLUMN days TEXT;
ALTER TABLE events ADD COLUMN until TEXT;
