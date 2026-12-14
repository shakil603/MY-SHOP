# MY SHOP

একটি হালকা, ওপেন-সোর্স (MIT লাইসেন্সের Node.js built-ins) storefront। কোনো browser `localStorage`-নির্ভর ডেমো ডেটা নেই: পণ্য, ব্যানার/মিডিয়া এবং গ্রাহকের অর্ডার সার্ভারের `data/store.json` ও `uploads/`-এ সংরক্ষিত হয়; একই সার্ভার ব্যবহার করা সব ভিজিটরের জন্য এগুলো দৃশ্যমান।

## চালানো

- Node.js 18 বা নতুন সংস্করণ ইনস্টল করুন। কোনো npm dependency লাগবে না।
- একটি শক্তিশালী অ্যাডমিন পাসওয়ার্ড সেট করে চালান:

```sh
ADMIN_PASSWORD='আপনার-দীর্ঘ-শক্তিশালী-পাসওয়ার্ড' PORT=3000 npm start
```

`ADMIN_PASSWORD` ছাড়া অ্যাডমিন অপারেশন বন্ধ থাকবে। প্রোডাকশনে HTTPS-সহ public Node.js host/container-এ চালান এবং persistent disk/volume mount করুন—কারণ `data/` ও `uploads/` সার্ভারের ফাইলসিস্টেমে থাকে। Ephemeral filesystem-যুক্ত serverless/static hosting-এ পুনরায় deploy/restart হলে ফাইল টিকে থাকার নিশ্চয়তা নেই; সেখানে persistent volume বা S3-compatible open-source storage (যেমন MinIO)-তে storage adapter যুক্ত করতে হবে। এই একক-instance JSON store বহু simultaneous writer-এর বড় স্কেলের ডাটাবেস নয়; বড় ট্রাফিকের জন্য PostgreSQL/SQLite-ভিত্তিক deployment দরকার।

অ্যাডমিন প্যানেল থেকে পণ্য/ব্যানার আপলোড ও মুছুন। পণ্য অর্ডার করলে তা সার্ভারে সংরক্ষিত হয় এবং অ্যাডমিন প্যানেলে গ্রাহকের তথ্যসহ দেখা যায়। মিডিয়া ফাইলের সীমা ১২ MB।
