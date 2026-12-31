package model

import (
	"errors"
	"slices"

	"github.com/QuantumNous/new-api/common"
)

const (
	pancakeSelfServiceSeconds int64 = 3 * 24 * 60 * 60
	pancakeReviewSeconds      int64 = 14 * 24 * 60 * 60
)

// A lot identifies only the part of a payment still in the topup bucket.
// OrderID zero denotes older, non-refundable funds (including redemption codes).
// The untracked tail is implicit so other wallets never need a growing ledger.
type topupLot struct {
	OrderID int   `json:"id,omitempty"`
	Left    int   `json:"left"`
	Until   int64 `json:"until,omitempty"`
}

type topupFunds struct {
	Held int        `json:"held,omitempty"`
	Lots []topupLot `json:"lots,omitempty"`
}

// Load under the same user lock as the balance. Keep empty lots until expiry
// so a later reversal of pre-consumption can return to the original order.
func (user *User) topupFunds(now int64) (*topupFunds, error) {
	f := &topupFunds{}
	if user.TopupFunds == "" {
		return f, nil
	}
	if err := common.UnmarshalJsonStr(user.TopupFunds, f); err != nil {
		return nil, err
	}
	total, gap := 0, 0
	kept := f.Lots[:0]
	for _, lot := range f.Lots {
		if lot.Left < 0 || lot.Left > user.QuotaTopup-total {
			return nil, errors.New("invalid top-up allocation")
		}
		total += lot.Left
		if lot.OrderID == 0 || now > lot.Until {
			gap += lot.Left
			continue
		}
		if gap > 0 {
			kept = append(kept, topupLot{Left: gap})
			gap = 0
		}
		kept = append(kept, lot)
	}
	f.Lots = kept
	return f, nil
}

func (f *topupFunds) encode() (string, error) {
	if len(f.Lots) == 0 && f.Held == 0 {
		return "", nil
	}
	data, err := common.Marshal(f)
	return string(data), err
}

func (f *topupFunds) lot(id int) *topupLot {
	for i := range f.Lots {
		if f.Lots[i].OrderID == id && id > 0 {
			return &f.Lots[i]
		}
	}
	return nil
}

// Capture only the net top-up. Paying off debt is already consumption.
func (b *BalanceBuckets) creditPancake(order *TopUp) error {
	before := b.Topup
	if err := creditMutation(common.BalanceBucketTopup, order.CreditQuota, ErrTopUpQuotaLimitExceeded)(b); err != nil {
		return err
	}
	gap := before
	for _, lot := range b.funds.Lots {
		gap -= lot.Left
	}
	if gap > 0 {
		b.funds.Lots = append(b.funds.Lots, topupLot{Left: gap})
	}
	b.funds.Lots = append(b.funds.Lots, topupLot{OrderID: order.Id, Left: b.Topup - before, Until: order.CompleteTime + pancakeReviewSeconds})
	return nil
}

// Spend FIFO across all sources, including non-refundable gaps. A ledger entry
// must never merge two orders, even when both debits came from the same bucket.
func (f *topupFunds) spend(amount int, ledger *common.BalanceLedger) {
	previous := 0
	for i := range f.Lots {
		if amount == 0 {
			return
		}
		lot := &f.Lots[i]
		take := min(amount, lot.Left)
		entry := common.BalanceLedgerEntry{Bucket: common.BalanceBucketTopup, Amount: take, TopupID: lot.OrderID}
		if lot.OrderID == 0 {
			entry.AfterTopupID = previous
		} else {
			previous = lot.OrderID
		}
		if take > 0 {
			lot.Left -= take
			amount -= take
			*ledger = append(*ledger, entry)
		}
	}
	if amount > 0 {
		*ledger = append(*ledger, common.BalanceLedgerEntry{Bucket: common.BalanceBucketTopup, Amount: amount, AfterTopupID: previous})
	}
}

func (b *BalanceBuckets) restoreTopup(entry common.BalanceLedgerEntry) {
	before := b.Topup
	b.credit(common.BalanceBucketTopup, entry.Amount)
	returned := b.Topup - before
	if b.funds == nil || returned == 0 {
		return
	}
	if lot := b.funds.lot(entry.TopupID); lot != nil {
		lot.Left += returned
		return
	}
	// A reversed non-Pancake debit belongs between the same two orders.
	// Any expired source predates all surviving lots. The tail stays implicit.
	lots := b.funds.Lots
	pos := 0
	if entry.AfterTopupID > 0 {
		for i := range lots {
			if lots[i].OrderID == entry.AfterTopupID {
				pos = i + 1
				break
			}
		}
	}
	if pos == len(lots) {
		return
	}
	if lots[pos].OrderID == 0 {
		lots[pos].Left += returned
		return
	}
	b.funds.Lots = slices.Insert(lots, pos, topupLot{Left: returned})
}
