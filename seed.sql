-- ReliefSwarm: schema + seed data (Bengaluru flood scenario)
-- Coordinates are approximate and for demo purposes only.

create table regions (
  id text primary key,
  name text not null,
  lat double precision not null,
  lng double precision not null,
  population int
);

create table suppliers (
  id text primary key,
  name text not null,
  type text not null,            -- warehouse | pharmacy_hub | fuel_depot
  lat double precision not null,
  lng double precision not null
);

create table inventory (
  id serial primary key,
  supplier_id text references suppliers(id),
  item text not null,            -- water_kits | food_packets | medical_kits | blankets | fuel_litres
  qty int not null
);

create table vehicles (
  id text primary key,
  type text not null,            -- truck | mini_truck | van
  capacity_units int not null,
  speed_kmph int not null,
  lat double precision not null,
  lng double precision not null,
  status text not null default 'idle'   -- idle | en_route | delayed | maintenance
);

create table risk_zones (
  id text primary key,
  lat double precision not null,
  lng double precision not null,
  radius_km double precision not null,
  severity text not null,        -- low | medium | high | severe
  source text not null,          -- weather | simulated
  active boolean default true,
  created_at timestamptz default now()
);

create table relief_requests (
  id text primary key,
  region_id text references regions(id),
  items jsonb not null,          -- [{ "item": "water_kits", "qty": 500 }]
  urgency text not null,
  status text default 'pending', -- pending | planned | dispatched | delivered | failed
  created_at timestamptz default now()
);

create table orders (
  id text primary key,
  request_id text references relief_requests(id),
  supplier_id text references suppliers(id),
  vehicle_id text references vehicles(id),
  items jsonb not null,
  status text default 'created',
  route jsonb,
  created_at timestamptz default now()
);

create table agent_logs (
  id serial primary key,
  agent text not null,
  event text not null,
  reasoning text,
  source text default 'rules',   -- llm | rules | fallback
  created_at timestamptz default now()
);

-- Regions (affected areas)
insert into regions (id, name, lat, lng, population) values
 ('R1','Bellandur',12.9257,77.6762,120000),
 ('R2','Varthur',12.9387,77.7413,95000),
 ('R3','Anekal',12.7108,77.6955,80000),
 ('R4','Sarjapur',12.8594,77.7866,70000),
 ('R5','Whitefield',12.9698,77.7500,150000),
 ('R6','Hebbal',13.0358,77.5970,110000);

-- Suppliers (depots outside the flood zone)
insert into suppliers (id, name, type, lat, lng) values
 ('S1','Peenya Central Warehouse','warehouse',13.0285,77.5197),
 ('S2','Yeshwanthpur APMC Food Hub','warehouse',13.0230,77.5490),
 ('S3','Hosakote Relief Depot','warehouse',13.0707,77.7982),
 ('S4','Nelamangala Logistics Park','warehouse',13.0990,77.3940),
 ('S5','Kengeri Medical Hub','pharmacy_hub',12.9170,77.4830),
 ('S6','Electronic City Fuel Depot','fuel_depot',12.8456,77.6603);

-- Inventory
insert into inventory (supplier_id, item, qty) values
 ('S1','water_kits',800),('S1','food_packets',600),('S1','blankets',400),
 ('S2','food_packets',1500),('S2','water_kits',300),
 ('S3','water_kits',1000),('S3','blankets',500),('S3','food_packets',400),
 ('S4','water_kits',1200),('S4','blankets',700),
 ('S5','medical_kits',600),('S5','water_kits',200),
 ('S6','fuel_litres',5000);

-- Vehicles
insert into vehicles (id, type, capacity_units, speed_kmph, lat, lng, status) values
 ('V1','truck',600,40,13.0285,77.5197,'idle'),
 ('V2','truck',600,40,13.0707,77.7982,'idle'),
 ('V3','mini_truck',250,50,13.0230,77.5490,'idle'),
 ('V4','mini_truck',250,50,12.9170,77.4830,'idle'),
 ('V5','van',120,55,12.9170,77.4830,'idle'),
 ('V6','van',120,55,12.8456,77.6603,'idle'),
 ('V7','truck',600,40,13.0990,77.3940,'idle'),
 ('V8','mini_truck',250,50,13.0707,77.7982,'maintenance');

-- Baseline risk zones (the weather agent will add/update more from live data)
insert into risk_zones (id, lat, lng, radius_km, severity, source) values
 ('Z1',12.9257,77.6762,1.5,'medium','weather');

-- Demo helper: the "Simulate Flood" button should insert this row
-- (severe zone sitting on the Bellandur approach road)
-- insert into risk_zones (id, lat, lng, radius_km, severity, source)
-- values ('Z_SIM1',12.9300,77.6900,3.0,'severe','simulated');

-- Demo helper: sample critical request
-- insert into relief_requests (id, region_id, items, urgency)
-- values ('REQ1','R2','[{"item":"water_kits","qty":500},{"item":"medical_kits","qty":200}]','critical');
