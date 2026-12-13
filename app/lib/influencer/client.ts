export async function fetchInfluencerData<T>(resource: 'home' | 'sales' | 'analytics' | 'campaigns'): Promise<T> {
  const response = await fetch(`/api/influencer/data?resource=${resource}`, { cache: 'no-store' });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || 'Influencer data could not be loaded');
  return body as T;
}
export type InfluencerDataCode = {
  id: string;
  code: string;
  commission: number | null;
  is_used: boolean;
  campaign_id: string | null;
  discount_amount: number;
  discount_type: 'fixed' | 'percentage';
};

export type InfluencerDataCampaign = {
  id: string;
  name: string;
  description?: string;
  status: string;
  end_date: string;
};

export type InfluencerDataOrder = {
  id: string;
  orderid: string;
  courseid: string;
  coursename: string;
  useremail: string;
  amount: number;
  discountamount: number | null;
  discountcode: string | null;
  status: string;
  created_at: string;
};
