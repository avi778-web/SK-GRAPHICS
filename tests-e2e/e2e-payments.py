import subprocess, time, os, sys, shutil, json, hmac, hashlib, urllib.request, urllib.error
from playwright.sync_api import sync_playwright
MONGOD=os.environ.get("MONGOD_BIN","mongod")
REPO_DIR=os.environ.get("REPO_DIR", os.path.abspath(os.path.join(os.path.dirname(__file__),"..")))
MOCK_RZP=os.environ.get("MOCK_RZP", os.path.join(os.path.dirname(__file__),"mock-razorpay.js"))
TMP_DIR=os.environ.get("TMP_DIR","/tmp")
MDB_DIR=os.path.join(TMP_DIR,"mdb")
STATE_FILE=os.path.join(TMP_DIR,"rzp-state.json")
LOG_FILE=os.path.join(TMP_DIR,"e2e-server.log")
shutil.rmtree(MDB_DIR,ignore_errors=True); os.makedirs(MDB_DIR,exist_ok=True); open(STATE_FILE,"w").write('{"orders":{},"payments":{},"refunds":[]}')
db=subprocess.Popen([MONGOD,"--dbpath",MDB_DIR,"--port","27099","--bind_ip","127.0.0.1","--quiet"],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL); time.sleep(4)
KEYID="rzp_"+"test"+"_E2eKeyId123"; KS="e2e_key_secret_123456"; WS="e2e_webhook_secret_123456"; ADMIN="b"*40; VIEWER="v"*40
env=dict(os.environ,PORT="8161",MONGODB_URI="mongodb://127.0.0.1:27099/skg",RAZORPAY_MODE="test",RAZORPAY_KEY_ID=KEYID,RAZORPAY_KEY_SECRET=KS,RAZORPAY_WEBHOOK_SECRET=WS,ADMIN_API_TOKEN=ADMIN,ADMIN_VIEWER_TOKEN=VIEWER,ARTWORK_SIGNING_SECRET="e2e_artwork_secret_123456",BLOB_READ_WRITE_TOKEN="vercel_blob_rw_e2e_placeholder",RZP_STATE_FILE=STATE_FILE,NODE_OPTIONS=f"--require {MOCK_RZP}")
env.pop("PII_ENCRYPTION_KEY",None)
srv=subprocess.Popen(["node","server.js"],cwd=REPO_DIR,env=env,stdout=open(LOG_FILE,"w"),stderr=subprocess.STDOUT); time.sleep(7)
B="http://127.0.0.1:8161"; res=[]
def ok(name,cond,extra=""): res.append((name,bool(cond),extra)); print(("PASS " if cond else "FAIL ")+name+(" | "+str(extra) if extra else ""))
def http(method,path,body=None,headers=None,raw=None):
    data=raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    h={"Content-Type":"application/json"}; h.update(headers or {})
    try:
        r=urllib.request.urlopen(urllib.request.Request(B+path,data=data,method=method,headers=h),timeout=30); return r.status,json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try: return e.code,json.loads(e.read() or b"{}")
        except: return e.code,{}
def setpay(**kw):
    s=json.load(open(STATE_FILE)); s["payments"][kw["id"]]=kw; json.dump(s,open(STATE_FILE,"w"))
def webhook(event,eid,**entities):
    body=json.dumps({"event":event,"account_id":"acc_x","payload":{k:{"entity":v} for k,v in entities.items()}}).encode()
    return http("POST","/api/payments/webhooks/razorpay",raw=body,headers={"x-razorpay-signature":hmac.new(WS.encode(),body,hashlib.sha256).hexdigest(),"x-razorpay-event-id":eid})
def sig(o,p): return hmac.new(KS.encode(),f"{o}|{p}".encode(),hashlib.sha256).hexdigest()
def checkout_via_ui(pg, name, phone):
    created={}
    pg.on("response",lambda r: created.update(req=json.loads(r.request.post_data or "{}"),status=r.status,body=r.json()) if r.url.endswith("/api/create-order") else None)
    pg.goto(B+"/",wait_until="load"); pg.wait_for_timeout(500)
    pg.evaluate("openConfiguredProductOptions('Custom Mugs')"); pg.wait_for_timeout(300); pg.tap("#optionsConfirmButton"); pg.wait_for_timeout(300)
    pg.evaluate("openCart()"); pg.wait_for_timeout(300); pg.locator("button:has-text('Proceed to Checkout')").first.tap(); pg.wait_for_timeout(500)
    pg.fill("#custName",name); pg.fill("#custPhone",phone); pg.fill("#custAddress","12 Test Street, Delhi 110001"); pg.check("#policyConsent")
    pg.select_option("#paymentMethod","Razorpay") if pg.locator("#paymentMethod option[value=Razorpay]").count() else pg.select_option("#paymentMethod",index=1)
    pg.wait_for_timeout(300); pg.locator("button:has-text('Pay with Razorpay')").first.tap(); pg.wait_for_timeout(2500)
    return created
try:
  with sync_playwright() as p:
    b=p.chromium.launch()
    # 0. health diagnostics
    st,h=http("GET","/api/payments/health"); ok("health reports config",st==200 and "problems" in h,h.get("problems"))
    # 1. COD order through the real UI
    ctx=b.new_context(viewport={"width":390,"height":844},is_mobile=True,has_touch=True); pg=ctx.new_page(); dialogs=[]; pg.on("dialog",lambda d:(dialogs.append(d.message),d.accept()))
    pg.goto(B+"/",wait_until="load"); pg.wait_for_timeout(500); pg.evaluate("openConfiguredProductOptions('Custom Mugs')"); pg.wait_for_timeout(300); pg.tap("#optionsConfirmButton"); pg.wait_for_timeout(300)
    pg.evaluate("openCart()"); pg.wait_for_timeout(300); pg.locator("button:has-text('Proceed to Checkout')").first.tap(); pg.wait_for_timeout(500)
    pg.fill("#custName","Cod Customer"); pg.fill("#custPhone","9811111111"); pg.fill("#custAddress","5 COD Lane, Delhi 110002"); pg.check("#policyConsent"); pg.wait_for_timeout(300)
    pg.locator("#orderSubmitBtn").tap(); pg.wait_for_timeout(2500); ok("COD order saved via UI (no error dialog)",not [d for d in dialogs if "could not" in d.lower()],dialogs[:1]); ctx.close()
    # 2. online payment: create-order via the real UI
    ctx=b.new_context(viewport={"width":390,"height":844},is_mobile=True,has_touch=True); pg=ctx.new_page()
    c=checkout_via_ui(pg,"Online Customer","9822222222"); ok("create-order returns Razorpay order",c.get("status") in (200,201) and c["body"].get("orderId","").startswith("order_MOCKORDER"),{k:c["body"].get(k) for k in ("amount","orderId")} if c else c)
    rec=c["body"]["orderRecordId"]; rzo=c["body"]["orderId"]; amount=c["body"]["amount"]; ok("amount is server-calculated in paise",amount==39900,amount)
    ok("create-order never returns a secret",KS not in json.dumps(c["body"]) and WS not in json.dumps(c["body"]))
    st,ps=http("GET",f"/api/payments/status?orderRecordId={rec}&razorpayOrderId={rzo}"); ok("status = CREATED/PENDING before payment",ps.get("state") in ("CREATED","PENDING"),ps.get("state"))
    setpay(id="pay_E2E00000001",order_id=rzo,amount=amount,currency="INR",status="captured",method="upi",captured=True)
    st,v=http("POST","/api/payments/verify",{"razorpay_order_id":rzo,"razorpay_payment_id":"pay_E2E00000001","razorpay_signature":"0"*64,"orderRecordId":rec}); ok("verify rejects a bad signature",st==400,st)
    st,v=http("POST","/api/payments/verify",{"razorpay_order_id":rzo,"razorpay_payment_id":"pay_E2E00000001","razorpay_signature":sig(rzo,"pay_E2E00000001"),"orderRecordId":rec}); ok("verify with good signature confirms payment",st==200 and v.get("confirmed"),v.get("trackingId")); tracking=v.get("trackingId")
    st,v2=http("POST","/api/payments/verify",{"razorpay_order_id":rzo,"razorpay_payment_id":"pay_E2E00000001","razorpay_signature":sig(rzo,"pay_E2E00000001"),"orderRecordId":rec}); ok("verify replay is idempotent",st==200 and v2.get("confirmed"))
    st,w=webhook("payment.captured","evt_cap_1",payment=dict(id="pay_E2E00000001",order_id=rzo,amount=amount,currency="INR",status="captured",method="upi",contact="+919822222222",email="x@y.z",vpa="a@upi")); ok("webhook accepted (already applied)",st==200 and w.get("outcome")=="already_applied",w)
    st,w=webhook("payment.captured","evt_cap_1",payment=dict(id="pay_E2E00000001",order_id=rzo,amount=amount,currency="INR",status="captured")); ok("same event id is ignored as duplicate",st==200 and w.get("duplicate"),w)
    st,w=http("POST","/api/payments/webhooks/razorpay",raw=b'{"event":"payment.captured"}',headers={"x-razorpay-signature":"0"*64}); ok("webhook with bad signature rejected",st==400)
    # 3. duplicate payment -> review, no auto refund
    setpay(id="pay_E2E00000002",order_id=rzo,amount=amount,currency="INR",status="captured",method="card",captured=True)
    st,w=webhook("payment.captured","evt_cap_2",payment=dict(id="pay_E2E00000002",order_id=rzo,amount=amount,currency="INR",status="captured",method="card")); ok("second capture flagged as duplicate",st==200 and w.get("outcome")=="duplicate",w)
    st,ps=http("GET",f"/api/payments/status?orderRecordId={rec}&razorpayOrderId={rzo}"); ok("order state = DUPLICATE_PAYMENT_REVIEW",ps.get("state")=="DUPLICATE_PAYMENT_REVIEW",ps.get("state"))
    A={"Authorization":"Bearer "+ADMIN}
    st,r=http("POST","/api/admin/payments/refund",{"orderId":rec,"paymentId":"pay_E2E00000001","reason":"duplicate_payment","idempotencyKey":"rf_e2e_primary_0001","confirm":True},headers=A); ok("cannot refund the ORIGINAL payment as 'duplicate'",st==409,r.get("message","")[:60])
    st,r=http("POST","/api/admin/payments/refund",{"orderId":rec,"paymentId":"pay_E2E00000002","reason":"duplicate_payment","idempotencyKey":"rf_e2e_dup_000001","confirm":True},headers=A); ok("admin refunds the duplicate",st==201 and r.get("refund",{}).get("razorpayRefundId","").startswith("rfnd_MOCK"),r.get("refund",{}).get("status"))
    st,r2=http("POST","/api/admin/payments/refund",{"orderId":rec,"paymentId":"pay_E2E00000002","reason":"duplicate_payment","idempotencyKey":"rf_e2e_dup_000001","confirm":True},headers=A); ok("refund replay with same key does not refund twice",st==200 and r2.get("replayed"))
    st,r3=http("POST","/api/admin/payments/refund",{"orderId":rec,"paymentId":"pay_E2E00000002","reason":"duplicate_payment","idempotencyKey":"rf_e2e_dup_000002","confirm":True},headers=A); ok("cannot over-refund the same payment",st==409,r3.get("message","")[:70])
    st,r4=http("POST","/api/admin/payments/refund",{"orderId":rec,"reason":"customer_request","idempotencyKey":"rf_e2e_noauth_01","confirm":True}); ok("refund without admin token is rejected",st==401)
    st,r5=http("POST","/api/admin/payments/refund",{"orderId":rec,"reason":"customer_request","idempotencyKey":"rf_e2e_viewer_01","confirm":True},headers={"Authorization":"Bearer "+VIEWER}); ok("refund with viewer token is forbidden (403)",st==403)
    st,r6=http("POST","/api/admin/payments/refund",{"orderId":rec,"amount":0.001,"reason":"customer_request","idempotencyKey":"rf_e2e_tiny_0001","confirm":True},headers=A); ok("refund rejects sub-rupee amount (0.001)",st==400)
    st,w=webhook("refund.processed","evt_ref_1",refund=dict(id="rfnd_MOCK1",payment_id="pay_E2E00000002",amount=amount,status="processed"),payment=dict(id="pay_E2E00000002",order_id=rzo,amount=amount)); ok("refund.processed webhook syncs",st==200,w)
    st,w_rf=webhook("refund.failed","evt_ref_fail_1",refund=dict(id="rfnd_FAIL1",payment_id="pay_E2E00000002",amount=100,status="failed"),payment=dict(id="pay_E2E00000002",order_id=rzo,amount=amount)); ok("refund.failed webhook handled safely",st==200,w_rf)
    st,ps=http("GET",f"/api/payments/status?orderRecordId={rec}&razorpayOrderId={rzo}"); ok("after duplicate refunded, order is PAID again",ps.get("state")=="PAID",ps.get("state"))
    # 4. track order (needs BOTH id and phone)
    st,t=http("POST","/api/orders/track",{"orderId":tracking,"phone":"9822222222"}); ok("track-order with correct ID + phone",st==200 and t.get("ok"),{k:t.get(k) for k in ("status","paymentStatus")})
    st,t=http("POST","/api/orders/track",{"orderId":tracking,"phone":"9800000000"}); ok("track-order with wrong phone gives generic miss",st in (404,200) and not t.get("ok"),t.get("message"))
    # 5. failed payment then retry
    ctx.close(); ctx=b.new_context(viewport={"width":390,"height":844},is_mobile=True,has_touch=True); pg=ctx.new_page()
    c2=checkout_via_ui(pg,"Retry Customer","9833333333"); rec2=c2["body"]["orderRecordId"]; rzo2=c2["body"]["orderId"]; am2=c2["body"]["amount"]
    ok("second checkout creates a new Razorpay order",rzo2!=rzo,rzo2)
    setpay(id="pay_E2E00000003",order_id=rzo2,amount=am2,currency="INR",status="failed",method="card",error_code="BAD_REQUEST_ERROR",error_description="Payment failed at bank")
    st,v=http("POST","/api/payments/verify",{"razorpay_order_id":rzo2,"razorpay_payment_id":"pay_E2E00000003","razorpay_signature":sig(rzo2,"pay_E2E00000003"),"orderRecordId":rec2}); ok("failed payment -> retryable 409",st==409 and v.get("retryable"),v.get("message"))
    st,w=webhook("payment.failed","evt_fail_1",payment=dict(id="pay_E2E00000003",order_id=rzo2,amount=am2,currency="INR",status="failed",error_code="BAD_REQUEST_ERROR",error_description="Payment failed at bank")); st2,ps=http("GET",f"/api/payments/status?orderRecordId={rec2}&razorpayOrderId={rzo2}"); ok("order state FAILED, retry allowed",ps.get("state")=="FAILED",ps.get("state"))
    setpay(id="pay_E2E00000004",order_id=rzo2,amount=am2,currency="INR",status="captured",method="upi",captured=True)
    st,w=webhook("order.paid","evt_paid_2",payment=dict(id="pay_E2E00000004",order_id=rzo2,amount=am2,currency="INR",status="captured"),order=dict(id=rzo2,amount=am2,amount_paid=am2,status="paid")); st2,ps=http("GET",f"/api/payments/status?orderRecordId={rec2}&razorpayOrderId={rzo2}"); ok("retry success via order.paid webhook -> PAID",ps.get("state")=="PAID",ps.get("state"))
    # 6. bank still confirming -> 202 then webhook completes
    ctx.close(); ctx=b.new_context(viewport={"width":390,"height":844},is_mobile=True,has_touch=True); pg=ctx.new_page()
    c3=checkout_via_ui(pg,"Slow Bank","9844444444"); rec3=c3["body"]["orderRecordId"]; rzo3=c3["body"]["orderId"]; am3=c3["body"]["amount"]
    setpay(id="pay_E2E00000005",order_id=rzo3,amount=am3,currency="INR",status="authorized",method="netbanking")
    st,v=http("POST","/api/payments/verify",{"razorpay_order_id":rzo3,"razorpay_payment_id":"pay_E2E00000005","razorpay_signature":sig(rzo3,"pay_E2E00000005"),"orderRecordId":rec3}); ok("authorized payment -> 202 pending",st==202 and v.get("pending"))

    # 7. ID-card checkout (same shared engine)
    import uuid
    def usig(path): return hmac.new(b"e2e_artwork_secret_123456",path.encode(),hashlib.sha256).hexdigest()
    cd=f"id-card-lanyard/card-design/{uuid.uuid4()}.png"; lg=f"id-card-lanyard/lanyard-logo/{uuid.uuid4()}.png"
    def idbody(key): return {"idempotencyKey":key,"quantity":10,"finish":"standard","name":"Id Customer","organizationName":"Test School","cardHolderText":"Student","phone":"9855555555","address":"9 School Road, Delhi 110003","instructions":"Blue lanyard please","policyAccepted":True,"uploads":{"cardDesign":{"pathname":cd,"signature":usig(cd)},"lanyardLogo":{"pathname":lg,"signature":usig(lg)}}}
    k1=str(uuid.uuid4()); st,io=http("POST","/api/id-card/orders",idbody(k1)); ok("ID card order created",st in (200,201) and io.get("razorpayOrderId","").startswith("order_MOCKORDER"),(st,io.get("message"),io.get("amount")))
    irec=io.get("orderRecordId"); irz=io.get("razorpayOrderId"); iam=io.get("amount")
    ok("ID card amount server-calculated",iam==95000,iam)
    st,io2=http("POST","/api/id-card/orders",idbody(k1)); ok("same idempotency key returns the same Razorpay order",st in (200,201) and io2.get("razorpayOrderId")==irz,st)
    setpay(id="pay_E2E00000006",order_id=irz,amount=iam,currency="INR",status="authorized",method="upi")
    st,v=http("POST","/api/id-card/verify",{"razorpay_order_id":irz,"razorpay_payment_id":"pay_E2E00000006","razorpay_signature":sig(irz,"pay_E2E00000006"),"orderRecordId":irec}); ok("ID card: authorized -> 202 pending",st==202 and v.get("pending"),st)
    setpay(id="pay_E2E00000006",order_id=irz,amount=iam,currency="INR",status="captured",method="upi",captured=True)
    st,v=http("POST","/api/id-card/verify",{"razorpay_order_id":irz,"razorpay_payment_id":"pay_E2E00000006","razorpay_signature":sig(irz,"pay_E2E00000006"),"orderRecordId":irec}); ok("ID card: captured -> confirmed",st==200 and v.get("confirmed"),(st,v.get("message")))
    st,io3=http("POST","/api/id-card/orders",idbody(str(uuid.uuid4()))); ok("ID card: same cart again -> ALREADY_PAID with receipt",st==409 and io3.get("code")=="ALREADY_PAID" and io3.get("receipt"),(st,io3.get("code")))
    st,ps=http("GET",f"/api/payments/status?orderRecordId={irec}&razorpayOrderId={irz}"); ok("ID card receipt status = PAID",ps.get("state")=="PAID",ps.get("state"))
    # 8. Private ZIP access checks
    zip_path=f"id-card-lanyard/student-data/{uuid.uuid4()}.zip"
    st,_=http("GET",f"/api/id-card/artwork?pathname={zip_path}"); ok("private ZIP unsigned rejected (403)",st==403,st)
    st,_=http("GET",f"/api/id-card/artwork?pathname={zip_path}&signature={usig(zip_path)}"); ok("private ZIP non-expiring legacy link rejected (403)",st==403,st)
    exp_past=int(time.time())-60; exp_sig=hmac.new(b"e2e_artwork_secret_123456",f"{zip_path}:{exp_past}".encode(),hashlib.sha256).hexdigest()
    st,_=http("GET",f"/api/id-card/artwork?pathname={zip_path}&exp={exp_past}&signature={exp_sig}"); ok("private ZIP expired signed link rejected (403)",st==403,st)
    # 9. Desktop viewport overflow & static product image framing checks
    for vp in [(1280,720),(1366,768),(1440,900)]:
      dctx=b.new_context(viewport={"width":vp[0],"height":vp[1]}); dpg=dctx.new_page()
      for route in ["/","/products/id-card-with-lanyard","/track-order","/privacy-policy","/terms-and-conditions"]:
        dpg.goto(B+route,wait_until="load"); dpg.wait_for_timeout(200)
        ov=dpg.evaluate("document.documentElement.scrollWidth > document.documentElement.clientWidth")
        ok(f"no horizontal overflow {route} @ {vp[0]}x{vp[1]}",not ov)
      dpg.goto(B+"/",wait_until="load"); dpg.wait_for_timeout(300)
      img_check=dpg.evaluate("() => { const imgs = [...document.querySelectorAll('#productGrid .product-media-static img')]; return { count: imgs.length, allContain: imgs.every(i => getComputedStyle(i).objectFit === 'contain'), hasTrack: document.querySelectorAll('.product-gallery-track').length }; }")
      ok(f"product cards static object-fit:contain @ {vp[0]}x{vp[1]}",img_check["count"]>0 and img_check["allContain"] and img_check["hasTrack"]==0,img_check)
      dctx.close()
    ctx.close(); b.close()
finally:
    srv.terminate(); time.sleep(1)
    # DB inspection while mongod is still up
    insp=subprocess.run(["node","-e","""
const m=require('mongoose');(async()=>{await m.connect('mongodb://127.0.0.1:27099/skg');const d=m.connection.db;
const o=await d.collection('orders').find({}).toArray();
const cod=o.find(x=>x.paymentMethod==='COD'); console.log('COD DOC KEYS:',Object.keys(cod).join(','),'| customer keys:',Object.keys(cod.customer).join(','));\nfor(const x of o){console.log('ORDER',x.customerName,'| type',x.paymentMethod,'| status',x.paymentStatus,'/',x.paymentState,'| total',x.total,'| email?',x.customer&&x.customer.email!==undefined,'| location?',!!(x.customer&&(x.customer.location||x.customer.locationCiphertext)),'| keys',Object.keys(x).filter(k=>!['_id','__v','createdAt','updatedAt'].includes(k)).length);}
console.log('collections:',(await d.listCollections().toArray()).map(c=>c.name).sort().join(', '));
for (const c of ['payment_attempts','webhook_events','refund_logs']) console.log(c,await d.collection(c).countDocuments());
const w=await d.collection('webhook_events').findOne({event:'payment.captured'});console.log('webhook payload stored:',JSON.stringify(w&&w.payload));
const sec=JSON.stringify(await d.collection('webhook_events').find({}).toArray());console.log('PII leaked into webhook_events?',/9822222222|x@y\\.z|a@upi/.test(sec));
await m.disconnect();})()"""],cwd=REPO_DIR,capture_output=True,text=True,timeout=60)
    print("\n--- DATABASE CONTENTS ---"); print(insp.stdout[-2500:],insp.stderr[-300:])
    db.terminate()
f=[r for r in res if not r[1]]; print(f"\nRESULT: {len(res)-len(f)}/{len(res)} passed"); [print("FAILED:",r[0],r[2]) for r in f]
