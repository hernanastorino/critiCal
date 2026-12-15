-- El pin del lugar que guarda el Calendario de Apple al elegirlo en Mapas
-- (X-APPLE-STRUCTURED-LOCATION): con él la Bandeja calcula los minutos desde casa sin
-- tener que encontrar la dirección escrita. Vacío para Google y para ubicaciones a mano.
alter table public.calendar_events
  add column if not exists lat double precision check (lat between -90 and 90),
  add column if not exists lon double precision check (lon between -180 and 180),
  add constraint calendar_events_pin_whole check ((lat is null) = (lon is null));
