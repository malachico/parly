/**
 * Throwaway-mail providers (§11): no new account on the hosted hub with one of these.
 * A subdomain counts too (x.mailinator.com).
 */
// ponytail: a static few hundred; the upstream disposable-email-domains list (~100k) if abuse gets past it
const DISPOSABLE = new Set(
  `0-mail.com 0815.ru 0clickemail.com 10minutemail.com 10minutemail.net 10minutemail.co.uk 10minemail.com 10mail.org
  10x9.com 1chuan.com 1pad.de 20minutemail.com 20minutemail.it 2prong.com 30minutemail.com 33mail.com
  3d-painting.com 4warding.com 4warding.net 4warding.org 60minutemail.com 675hosting.com 6paq.com 6url.com 7tags.com
  9ox.net a-bc.net afrobacon.com agedmail.com ajaxapp.net amilegit.com amiri.net amiriindustries.com anonbox.net
  anonymbox.com antichef.com antichef.net antispam.de armyspy.com baxomale.ht.cx beefmilk.com binkmail.com bio-muesli.net
  bobmail.info bodhi.lawlita.com bofthew.com brefmail.com bsnow.net bugmenot.com bumpymail.com burnermail.io
  burstmail.info buymoreplays.com byom.de casualdx.com cellurl.com centermail.com chammy.info cheatmail.de chogmail.com
  choicemail1.com clixser.com cool.fr.nf correo.blogos.net cosmorph.com courriel.fr.nf courrieltemporaire.com
  cubiclink.com curryworld.de cust.in dacoolest.com dandikmail.com dayrep.com deadaddress.com deadspam.com despam.it
  despammed.com devnullmail.com dfgh.net digitalsanctuary.com discard.email discardmail.com discardmail.de
  disposableaddress.com disposableemailaddresses.com disposableinbox.com dispose.it disposeamail.com dispostable.com
  dodgeit.com dodgit.com dodgit.org donemail.ru dontreg.com dontsendmespam.de drdrb.com drdrb.net dump-email.info
  dumpandjunk.com dumpmail.de dumpyemail.com e4ward.com easytrashmail.com einrot.com email60.com emaildienst.de
  emailgo.de emailias.com emailigo.de emailinfive.com emailisvalid.com emaillime.com emailmiser.com emailondeck.com
  emailsensei.com emailtemporanea.com emailtemporanea.net emailtemporario.com.br emailthe.net emailtmp.com emailto.de
  emailwarden.com emailx.at.hm emailxfer.com emeil.in emeil.ir emz.net enterto.com ephemail.net etranquil.com
  etranquil.net etranquil.org evopo.com explodemail.com eyepaste.com fakeinbox.com fakeinformation.com
  fakemail.fr fakemailgenerator.com fansworldwide.de fastacura.com fastchevy.com fastchrysler.com fastkawasaki.com
  fastmazda.com fastmitsubishi.com fastnissan.com fastsubaru.com fastsuzuki.com fasttoyota.com fastyamaha.com
  fightallspam.com filzmail.com fizmail.com fleckens.hu frapmail.com friendlymail.co.uk fuckingduh.com fudgerub.com
  garliclife.com get1mail.com get2mail.fr getairmail.com getmails.eu getnada.com getonemail.com getonemail.net
  ghosttexter.de girlsundertheinfluence.com gishpuppy.com gowikibooks.com gowikicampus.com great-host.in greensloth.com
  guerillamail.biz guerillamail.com guerillamail.de guerillamail.net guerillamail.org guerrillamail.biz
  guerrillamail.com guerrillamail.de guerrillamail.info guerrillamail.net guerrillamail.org guerrillamailblock.com
  gustr.com h.mintemail.com h8s.org haltospam.com harakirimail.com hatespam.org herp.in hidemail.de hidzz.com
  hmamail.com hochsitze.com hopemail.biz hulapla.de ieatspam.eu ieatspam.info ihateyoualot.info
  iheartspam.org imails.info inbax.tk inboxalias.com inboxclean.com inboxclean.org inboxkitten.com
  incognitomail.com incognitomail.net incognitomail.org insorg-mail.info ipoo.org irish2me.com jetable.com
  jetable.fr.nf jetable.net jetable.org jnxjn.com jourrapide.com jsrsolutions.com kasmail.com kaspop.com keepmymail.com
  killmail.com killmail.net kir.ch.tc klassmaster.com klassmaster.net klzlk.com koszmail.pl kurzepost.de lawlita.com
  letthemeatspam.com lhsdv.com lifebyfood.com link2mail.net litedrop.com lol.ovpn.to lookugly.com lopl.co.cc lortemail.dk
  lovemeleaveme.com lr78.com lroid.com m4ilweb.info maboard.com mail-temporaire.fr mail.mezimages.net mail1a.de
  mail2rss.org mail333.com mail4trash.com mailbidon.com mailcatch.com maildrop.cc maildx.com maileater.com
  mailexpire.com mailfa.tk mailforspam.com mailfreeonline.com mailguard.me mailimate.com mailin8r.com mailinater.com
  mailinator.com mailinator.net mailinator.org mailinator2.com mailincubator.com mailismagic.com mailme.ir mailme.lv
  mailme24.com mailmetrash.com mailmoat.com mailnator.com mailnesia.com mailnull.com mailpick.biz mailrock.biz
  mailsac.com mailscrap.com mailseal.de mailsiphon.com mailslapping.com mailslite.com mailtemp.info
  mailtome.de mailtothis.com mailtrash.net mailtv.net mailzilla.com mailzilla.org makemetheking.com manybrain.com
  mbx.cc mega.zik.dj meinspamschutz.de meltmail.com messagebeamer.de mezimages.net mierdamail.com mintemail.com
  moburl.com moncourrier.fr.nf monemail.fr.nf monmail.fr.nf msa.minsmail.com mt2009.com mt2014.com mx0.wwwnew.eu
  mycleaninbox.net mymail-in.net mymailoasis.com mypacks.net mypartyclip.de myphantomemail.com mysamp.de myspaceinc.com
  myspaceinc.net myspacepimpedup.com mytemp.email mytempemail.com mytrashmail.com nabuma.com nepwk.com
  nervmich.net nervtmich.net netmails.com netmails.net neverbox.com nice-4u.com nincsmail.hu nmail.cf nobulk.com
  noclickemail.com nogmailspam.info nomail.xl.cx nomail2me.com nomorespamemails.com nospam.ze.tc nospam4.us nospamfor.us
  nospammail.net notmailinator.com nowmymail.com nurfuerspam.de nwldx.com objectmail.com
  obobbo.com odnorazovoe.ru oneoffemail.com onewaymail.com onlatedotcom.info oopi.org ordinaryamerican.net
  otherinbox.com ourklips.com outlawspam.com ovpn.to owlpic.com pancakemail.com pjjkp.com plexolan.de 
  politikerclub.de poofy.org pookmail.com privy-mail.com proxymail.eu prtnx.com punkass.com putthisinyourspamdatabase.com
  quickinbox.com rcpt.at recode.me recursor.net regbypass.com rejectmail.com rhyta.com rklips.com rmqkr.net
  rppkn.com rtrtr.com s0ny.net safersignup.de safetymail.info safetypost.de sandelf.de
  saynotospams.com selfdestructingmail.com sendspamhere.com sharklasers.com shieldedmail.com shiftmail.com shitmail.me
  shortmail.net skeefmail.com slaskpost.se slopsbox.com smashmail.de smellfear.com snakemail.com
  sneakemail.com snkmail.com sofimail.com sofort-mail.de sogetthis.com soodonims.com spam.la spam.su spam4.me
  spamavert.com spambob.com spambob.net spambob.org spambog.com spambog.de spambog.ru spambox.info spambox.us
  spamcannon.com spamcannon.net spamcero.com spamcon.org spamcorptastic.com spamcowboy.com spamcowboy.net spamcowboy.org
  spamday.com spamex.com spamfree24.com spamfree24.de spamfree24.eu spamfree24.info spamfree24.net spamfree24.org
  spamgourmet.com spamgourmet.net spamgourmet.org spamherelots.com spamhereplease.com spamhole.com spamify.com
  spaml.com spaml.de spammotel.com spamobox.com spamslicer.com spamspot.com spamthis.co.uk spamthisplease.com
  spamtrail.com speed.1s.fr spoofmail.de stuffmail.de supergreatmail.com supermailer.jp suremail.info tagyourself.com
  teewars.org teleworm.com teleworm.us tempail.com tempalias.com tempe-mail.com tempemail.biz tempemail.com
  tempemail.net tempinbox.co.uk tempinbox.com tempmail.it tempmail.net tempmail.plus tempmail2.com tempmailaddress.com
  tempmailo.com tempomail.fr temporarily.de temporarioemail.com.br temporaryemail.net temporaryforwarding.com
  temporaryinbox.com temp-mail.org temp-mail.io thanksnospam.info thankyou2010.com thisisnotmyrealemail.com
  throwam.com throwawayemailaddress.com throwawaymail.com tilien.com tmail.ws tmailinator.com toiea.com tradermail.info
  trash-amil.com trash-mail.at trash-mail.com trash-mail.de trash2009.com trashdevil.com trashdevil.de trashemail.de
  trashmail.at trashmail.com trashmail.de trashmail.me trashmail.net trashmail.org trashmail.ws trashmailer.com
  trashymail.com trashymail.net trbvm.com trillianpro.com tryalert.com turual.com twinmail.de tyldd.com uggsrock.com
  upliftnow.com uplipht.com venompen.com veryrealemail.com viditag.com viewcastmedia.com viewcastmedia.net
  viewcastmedia.org vomoto.com vpn.st vsimcard.com vubby.com walala.org walkmail.net webemail.me webm4il.info
  wegwerfadresse.de wegwerfemail.de wegwerfmail.de wegwerfmail.net wegwerfmail.org wetrainbayarea.com wetrainbayarea.org
  wh4f.org whyspam.me willselfdestruct.com winemaven.info wronghead.com wuzup.net wuzupmail.net www.e4ward.com
  wwwnew.eu xagloo.com xemaps.com xents.com xmaily.com xoxy.net yep.it yogamaven.com yopmail.com yopmail.fr yopmail.net
  youmailr.com ypmail.webarnak.fr.eu.org yuurok.com zehnminuten.de zehnminutenmail.de zippymail.info zoaxe.com zoemail.org
  emailfake.com fakemail.net mohmal.com moakt.com dropmail.me 1secmail.com 1secmail.net 1secmail.org esiix.com
  wwjmp.com xojxe.com yoggm.com kzccv.com qiott.com tempr.email spamgourmet.net mail.tm mailbox.in.ua minuteinbox.com
  emltmp.com tmpmail.org tmpmail.net mailpoof.com crazymailing.com fexbox.org fexpost.com mailto.plus`.split(/\s+/),
);

/** True when the email's domain, or a parent of it, is a throwaway-mail provider. */
export function isDisposable(domain: string): boolean {
  const parts = domain.toLowerCase().split('.');
  return parts.some((_, i) => i < parts.length - 1 && DISPOSABLE.has(parts.slice(i).join('.')));
}
