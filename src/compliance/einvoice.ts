import {
  array,
  dict,
  isDict,
  isRef,
  name,
  ref,
  str,
  type PdfDict,
} from '../pdf/objects.js';
import { deref, parsePdf } from '../pdf/parser.js';
import { assertNotSignedForMutation } from '../pdf/signature-guard.js';
import { enforcePdfA, type PdfAValidationResult } from './index.js';

export type AFRelationship = 'Data' | 'Source' | 'Alternative' | 'Supplement';

export interface CiiInvoiceParty {
  name: string;
  gstinOrVat?: string;
  countryCode?: string;
}

export interface CiiLineItem {
  description: string;
  quantity?: number;
  unitCode?: string;
  rate?: number;
  taxPercent?: number;
  amount: number;
}

export interface CiiInvoiceInput {
  invoiceNumber: string;
  issueDate: string;
  typeCode?: string;
  currency?: string;
  seller: CiiInvoiceParty;
  buyer: CiiInvoiceParty;
  subtotal?: number;
  taxTotal?: number;
  grandTotal: number;
  lineItems?: CiiLineItem[];
}

export interface AttachEInvoiceOptions {
  filename?: string;
  relationship?: AFRelationship;
  mimeType?: string;
  description?: string;
  enforcePdfA3?: boolean;
  title?: string;
  author?: string;
  allowModifySigned?: boolean;
}

export interface AttachEInvoiceResult {
  bytes: Buffer;
  validation: PdfAValidationResult;
  filename: string;
  embeddedBytes: number;
}

function escapeXmlValue(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function toCiiDate102(rawDate: string): string {
  const digits = rawDate.replace(/\D/g, '');
  if (/^\d{8}$/.test(digits)) {
    if (rawDate.match(/^\d{2}[-/.]\d{2}[-/.]\d{4}$/)) {
      return `${digits.slice(4, 8)}${digits.slice(2, 4)}${digits.slice(0, 2)}`;
    }
    return digits;
  }
  const parsed = new Date(rawDate);
  if (!Number.isNaN(parsed.getTime())) {
    const y = String(parsed.getUTCFullYear()).padStart(4, '0');
    const m = String(parsed.getUTCMonth() + 1).padStart(2, '0');
    const d = String(parsed.getUTCDate()).padStart(2, '0');
    return `${y}${m}${d}`;
  }
  return '20260101';
}

export function buildCiiXml(
  input: CiiInvoiceInput,
  opts: { profile?: 'factur-x-minimum' | 'en16931' } = {},
): string {
  const profile = opts.profile ?? 'factur-x-minimum';
  const guidelineId =
    profile === 'en16931'
      ? 'urn:cen.eu:en16931:2017#compliant#urn:factur-x.eu:1p0:en16931'
      : 'urn:factur-x.eu:1p0:minimum';
  const currency = input.currency ?? 'INR';
  const subtotal = input.subtotal ?? input.grandTotal - (input.taxTotal ?? 0);
  const taxTotal = input.taxTotal ?? Math.max(0, input.grandTotal - subtotal);
  const issue102 = toCiiDate102(input.issueDate);

  const linesXml = (input.lineItems ?? [])
    .map(
      (item, idx) => `
    <ram:IncludedSupplyChainTradeLineItem>
      <ram:AssociatedDocumentLineDocument>
        <ram:LineID>${idx + 1}</ram:LineID>
      </ram:AssociatedDocumentLineDocument>
      <ram:SpecifiedTradeProduct>
        <ram:Name>${escapeXmlValue(item.description)}</ram:Name>
      </ram:SpecifiedTradeProduct>
      <ram:SpecifiedLineTradeAgreement>
        <ram:NetPriceProductTradePrice>
          <ram:ChargeAmount>${(item.rate ?? item.amount).toFixed(2)}</ram:ChargeAmount>
        </ram:NetPriceProductTradePrice>
      </ram:SpecifiedLineTradeAgreement>
      <ram:SpecifiedLineTradeDelivery>
        <ram:BilledQuantity unitCode="${escapeXmlValue(item.unitCode ?? 'C62')}">${(item.quantity ?? 1).toFixed(2)}</ram:BilledQuantity>
      </ram:SpecifiedLineTradeDelivery>
      <ram:SpecifiedLineTradeSettlement>
        <ram:ApplicableTradeTax>
          <ram:TypeCode>VAT</ram:TypeCode>
          <ram:CategoryCode>S</ram:CategoryCode>
          <ram:RateApplicablePercent>${(item.taxPercent ?? 0).toFixed(2)}</ram:RateApplicablePercent>
        </ram:ApplicableTradeTax>
        <ram:SpecifiedTradeSettlementLineMonetarySummation>
          <ram:LineTotalAmount>${item.amount.toFixed(2)}</ram:LineTotalAmount>
        </ram:SpecifiedTradeSettlementLineMonetarySummation>
      </ram:SpecifiedLineTradeSettlement>
    </ram:IncludedSupplyChainTradeLineItem>`,
    )
    .join('');

  return `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100"
  xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100"
  xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">
  <rsm:ExchangedDocumentContext>
    <ram:GuidelineSpecifiedDocumentContextParameter>
      <ram:ID>${guidelineId}</ram:ID>
    </ram:GuidelineSpecifiedDocumentContextParameter>
  </rsm:ExchangedDocumentContext>
  <rsm:ExchangedDocument>
    <ram:ID>${escapeXmlValue(input.invoiceNumber)}</ram:ID>
    <ram:TypeCode>${escapeXmlValue(input.typeCode ?? '380')}</ram:TypeCode>
    <ram:IssueDateTime>
      <udt:DateTimeString format="102">${issue102}</udt:DateTimeString>
    </ram:IssueDateTime>
  </rsm:ExchangedDocument>
  <rsm:SupplyChainTradeTransaction>${linesXml}
    <ram:ApplicableHeaderTradeAgreement>
      <ram:SellerTradeParty>
        <ram:Name>${escapeXmlValue(input.seller.name)}</ram:Name>${
          input.seller.countryCode
            ? `\n        <ram:PostalTradeAddress><ram:CountryID>${escapeXmlValue(input.seller.countryCode)}</ram:CountryID></ram:PostalTradeAddress>`
            : ''
        }${
          input.seller.gstinOrVat
            ? `\n        <ram:SpecifiedTaxRegistration><ram:ID schemeID="VA">${escapeXmlValue(input.seller.gstinOrVat)}</ram:ID></ram:SpecifiedTaxRegistration>`
            : ''
        }
      </ram:SellerTradeParty>
      <ram:BuyerTradeParty>
        <ram:Name>${escapeXmlValue(input.buyer.name)}</ram:Name>${
          input.buyer.gstinOrVat
            ? `\n        <ram:SpecifiedTaxRegistration><ram:ID schemeID="VA">${escapeXmlValue(input.buyer.gstinOrVat)}</ram:ID></ram:SpecifiedTaxRegistration>`
            : ''
        }
      </ram:BuyerTradeParty>
    </ram:ApplicableHeaderTradeAgreement>
    <ram:ApplicableHeaderTradeDelivery/>
    <ram:ApplicableHeaderTradeSettlement>
      <ram:InvoiceCurrencyCode>${escapeXmlValue(currency)}</ram:InvoiceCurrencyCode>
      <ram:ApplicableTradeTax>
        <ram:CalculatedAmount>${taxTotal.toFixed(2)}</ram:CalculatedAmount>
        <ram:TypeCode>VAT</ram:TypeCode>
        <ram:BasisAmount>${subtotal.toFixed(2)}</ram:BasisAmount>
        <ram:CategoryCode>S</ram:CategoryCode>
      </ram:ApplicableTradeTax>
      <ram:SpecifiedTradeSettlementHeaderMonetarySummation>
        <ram:LineTotalAmount>${subtotal.toFixed(2)}</ram:LineTotalAmount>
        <ram:TaxBasisTotalAmount>${subtotal.toFixed(2)}</ram:TaxBasisTotalAmount>
        <ram:TaxTotalAmount currencyID="${escapeXmlValue(currency)}">${taxTotal.toFixed(2)}</ram:TaxTotalAmount>
        <ram:GrandTotalAmount>${input.grandTotal.toFixed(2)}</ram:GrandTotalAmount>
        <ram:DuePayableAmount>${input.grandTotal.toFixed(2)}</ram:DuePayableAmount>
      </ram:SpecifiedTradeSettlementHeaderMonetarySummation>
    </ram:ApplicableHeaderTradeSettlement>
  </rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>`;
}

export function attachEInvoice(
  pdfInput: Buffer,
  xmlInput: string | Buffer,
  opts: AttachEInvoiceOptions = {},
): AttachEInvoiceResult {
  const xmlBytes = typeof xmlInput === 'string' ? Buffer.from(xmlInput, 'utf8') : xmlInput;
  if (!Buffer.isBuffer(xmlBytes) || xmlBytes.length === 0) {
    throw new Error('attachEInvoice requires non-empty XML content');
  }

  const filename = opts.filename ?? 'factur-x.xml';
  const relationship = opts.relationship ?? 'Data';
  const mimeType = opts.mimeType ?? 'text/xml';

  const parsed = parsePdf(pdfInput);
  assertNotSignedForMutation(parsed, 'attach e-invoice XML to signed PDF', opts.allowModifySigned);

  const rootRef = parsed.trailer.map.get('Root');
  const root = deref(parsed, rootRef);
  if (!isDict(root) || !isRef(rootRef)) {
    throw new Error('Invalid PDF Catalog');
  }

  let nextNum = parsed.maxObjNum + 1;
  const embeddedNum = nextNum++;
  const filespecNum = nextNum++;

  const nowPdf = `D:${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}Z`;
  parsed.objects.set(embeddedNum, {
    num: embeddedNum,
    gen: 0,
    object: {
      kind: 'stream',
      dict: dict({
        Type: name('EmbeddedFile'),
        Subtype: name(mimeType),
        Params: dict({
          Size: xmlBytes.length,
          CreationDate: str(nowPdf),
          ModDate: str(nowPdf),
        }),
        Length: xmlBytes.length,
      }),
      raw: xmlBytes,
    },
  });

  parsed.objects.set(filespecNum, {
    num: filespecNum,
    gen: 0,
    object: dict({
      Type: name('Filespec'),
      F: str(filename),
      UF: str(filename),
      Desc: str(opts.description ?? 'Factur-X / EN 16931 Structured E-Invoice XML'),
      AFRelationship: name(relationship),
      EF: dict({
        F: ref(embeddedNum, 0),
        UF: ref(embeddedNum, 0),
      }),
    }),
  });

  const existingNames = deref(parsed, root.map.get('Names'));
  const namesMap = new Map(isDict(existingNames) ? existingNames.map : undefined);
  const existingEf = deref(parsed, namesMap.get('EmbeddedFiles'));
  const efItems: Array<PdfDict | ReturnType<typeof str> | ReturnType<typeof ref>> = [];
  if (isDict(existingEf)) {
    const arr = deref(parsed, existingEf.map.get('Names'));
    if (arr && typeof arr === 'object' && 'kind' in arr && arr.kind === 'array') {
      efItems.push(...(arr.items as never[]));
    }
  }
  efItems.push(str(filename), ref(filespecNum, 0));
  namesMap.set('EmbeddedFiles', dict({ Names: array(efItems) }));
  root.map.set('Names', dict(namesMap));

  const existingAf = deref(parsed, root.map.get('AF'));
  const afItems =
    existingAf && typeof existingAf === 'object' && 'kind' in existingAf && existingAf.kind === 'array'
      ? [...existingAf.items, ref(filespecNum, 0)]
      : [ref(filespecNum, 0)];
  root.map.set('AF', array(afItems));
  parsed.maxObjNum = nextNum - 1;

  const pdfaRes = enforcePdfA(parsed, {
    level: 'PDF/A-3b',
    title: opts.title ?? 'Electronic Invoice (PDF/A-3b)',
    author: opts.author ?? 'ONEX Engine',
    throwOnUnembeddedFonts: opts.enforcePdfA3 !== false,
    allowModifySigned: opts.allowModifySigned,
  });

  return {
    bytes: pdfaRes.bytes,
    validation: pdfaRes.validation,
    filename,
    embeddedBytes: xmlBytes.length,
  };
}
