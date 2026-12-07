import { Product } from "@/types/shop";
import { useTranslation } from "@/hooks/useTranslation";
import { assetUrl } from "@/lib/assetUrl";

interface ProductCardProps {
  product: Product;
  onProductClick: (product: Product) => void;
}

export const ProductCard = ({ product, onProductClick }: ProductCardProps) => {
  const { t } = useTranslation();
  
  // Check if product is completely sold out (no stock in any size for any color)
  // Only applies when stock is enforced ("Just sell stock" = yes); otherwise
  // out-of-stock items can still be pre-ordered, so they're never "sold out".
  // "Just sell stock" is per color, so a color only counts as sold out if it
  // enforces stock itself.
  const isSoldOut = product.colors.every(color =>
    (color.justStock ?? product.justStock) === "yes" &&
    color.sizes.every(size => (size.stock ?? 0) <= 0)
  );

  return (
    <div 
      className="bg-product-card rounded-lg p-4 cursor-pointer transition-transform hover:scale-105 relative"
      onClick={() => onProductClick(product)}
    >
      <div className="aspect-square mb-4 flex items-center justify-center bg-white rounded-lg overflow-hidden relative">
        <img
          src={assetUrl(product.image) || assetUrl('/placeholder.png')}
          alt={product.name}
          className={`w-full h-full object-contain ${isSoldOut ? "opacity-40 grayscale" : ""}`}
        />
        {isSoldOut && (
          <span className="absolute top-2 left-2 bg-foreground/85 text-background text-[11px] font-semibold uppercase tracking-wide px-2 py-1 rounded">
            {t("soldOut")}
          </span>
        )}
      </div>

      <h3 className="font-medium text-product-card-foreground mb-2 text-sm">
        {product.name}
      </h3>
      
      <div className="text-lg font-semibold text-product-card-foreground mb-3">
        CHF {product.price.toFixed(2)}
      </div>
      
      <div className="flex space-x-2">
        {product.colors.map((color, index) => (
          <div
            key={index}
            className="w-4 h-4 rounded-sm border border-border"
            style={{ backgroundColor: color.code }}
          />
        ))}
      </div>
    </div>
  );
};