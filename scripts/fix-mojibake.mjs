import fs from 'fs';
const files=['components/admin-panel.tsx','components/storefront.tsx','components/shop-view.tsx','components/catalog-home.tsx','components/product-view.tsx','components/account-panel.tsx'];
for(const f of files){try{let s=fs.readFileSync(f,'utf8');let o=s;s=s.split('\u00c3\u00a2\u20ac\u201d').join('-');s=s.replace(/\u00c3[^\x00-\x7F]{1,3}/g,'-');if(s!==o){fs.writeFileSync(f,s);console.log(f,'fixed')}else console.log(f,'clean')}catch(e){console.log(f,e.message)}}
