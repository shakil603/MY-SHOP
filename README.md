# MY SHOP

বাংলা storefront। Public deployment-এ persistent save করার জন্য **Node.js 22 + SQLite** ব্যবহার করা হয়েছে—দুটিই ওপেন-সোর্স। SQLite database ও uploaded media Docker-এর persistent volumes-এ থাকে। Public customer পণ্য/ব্যানার দেখতে ও অর্ডার জমা দিতে পারে; customer contact details কেবল admin login-এ দেখা যায়।

## Live deployment architecture

Vercel serverless filesystem স্থায়ী নয়, তাই Vercel function-এর ভেতরে SQLite ফাইল রাখলে restart/deploy-এর পর data হারাতে পারে। এজন্য durable Node server আলাদা persistent-volume host-এ চালাতে হবে। Vercel frontend-এর `/api/*` functions ওই Node server-এ proxy করে। এই architecture-এর database পুরোপুরি self-hosted।

### 1. Persistent Node server চালু করুন

Docker ও Docker Compose-সহ একটি public VPS/container host নিন, যেখানে persistent Docker volumes রাখা হয়। Host-এ repo clone করে `cp .env.example .env` চালান, তারপর placeholder-গুলো নিজের production value দিয়ে বদলান:

```dotenv
ADMIN_PASSWORD=আপনার-দীর্ঘ-শক্তিশালী-অ্যাডমিন-পাসওয়ার্ড
SESSION_SECRET=openssl-rand-base64-48-দিয়ে-তৈরি-গোপন-মান
PUBLIC_BASE_URL=https://আপনার-backend-domain
PORT=3000
```

`SESSION_SECRET` বানাতে `openssl rand -base64 48` চালান এবং output-টি `.env`-এ বসান। Secret কখনো source control-এ commit করবেন না। তারপর চালান:

```sh
docker compose up -d --build
```

Backend-এ `https://আপনার-backend-domain/api/health` খুললে `{"ok":true,"database":"sqlite"...}` আসা উচিত। `myshop-data` volume-এ SQLite database এবং `myshop-uploads` volume-এ ছবি/ভিডিও থাকবে। Container update/restart-এ volume রেখে দিতে হবে; `docker compose down -v` চালালে persisted data মুছে যাবে। HTTPS reverse proxy (যেমন Caddy বা Nginx) দিয়ে backend-কে public করুন এবং `PUBLIC_BASE_URL`-এ সেই HTTPS address দিন।

Local development-এ Node 22.5+ দিয়ে চালানো যায়:

```sh
ADMIN_PASSWORD='local-password' SESSION_SECRET='local-development-secret' PORT=3000 npm start
```

## 2. Vercel frontend-কে backend-এর সাথে যুক্ত করুন

Vercel Project → **Settings → Environment Variables**-এ `MYSHOP_BACKEND_URL` যোগ করুন—শুধু backend origin, path নয়; যেমন `https://api.example.com`. Production/Preview যে environment-এ চালাবেন, সেখানে যোগ করুন। Vercel-এ redeploy করুন।

Vercel-এর `/api/*` routes backend-এ proxy করবে; পণ্য, ব্যানার, মিডিয়া ও অর্ডারের সব data SQLite/filesystem persistent volume-এ থাকবে। `/api/health` দিয়েও backend health-check করতে পারবেন। `MYSHOP_BACKEND_URL` সেট না থাকলে API 503-তে স্পষ্ট setup error দেবে, আর backend অনুপলব্ধ হলে 502 দেবে।

## Data safety

- SQLite একক backend instance-এর জন্য; একই SQLite volume একাধিক app instance-এ share করবেন না।
- Docker volumes-এর নিয়মিত backup নিন—database-এর পাশাপাশি `uploads`-ও backup করতে হবে।
- Upload সর্বোচ্চ ৩ MB।
- আগের browser `localStorage`-এর পুরোনো data আলাদা browser storage-এ ছিল; তা স্বয়ংক্রিয়ভাবে নতুন SQLite-এ আসে না।
