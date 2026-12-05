'use strict';
const Maps=require('../web/location-maps.js');
const Details=require('../web/production-details.js');
const addressCSS='a.map-address{color:inherit;text-decoration:underline;text-underline-offset:1px;overflow-wrap:anywhere}';

function addressMarkup(snapshot,kind,address,esc){
 const text=esc(address);
 if(snapshot.navigationLinks!==1||typeof address!=='string'||!address.trim())return text;
 const location=snapshot.location||{};
 const spec=Details.places[kind];
 const link=spec&&location[spec.address]?.trim()===address.trim()?location[spec.link]:'';
 // Maps URL validation can normalize the URL. Retain the original safe
 // destination, including its short form, in the PDF annotation.
 const stored=typeof link==='string'?link.trim():'';
 const destination=stored.length<=4096&&Maps.inspect(stored).url&&!/[\u0000-\u001f\u007f]/.test(stored)
  ?stored:Maps.openURL('',address.toWellFormed());
 return `<a class="map-address" href="${esc(destination)}">${text}</a>`;
}

module.exports={addressMarkup,addressCSS};
