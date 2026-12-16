import { Box, HStack, IconButton, type BoxProps } from '@chakra-ui/react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeftIcon, ChevronRightIcon } from './icons';

type ScrollableNavProps = {
	children: ReactNode;
	/** Extra props on the outer track (pill background, padding, radius). */
	trackProps?: BoxProps;
};

const SCROLL_STEP = 220;

function ScrollableNav({ children, trackProps }: ScrollableNavProps) {
	const scrollerRef = useRef<HTMLDivElement>(null);
	const [canScrollLeft, setCanScrollLeft] = useState(false);
	const [canScrollRight, setCanScrollRight] = useState(false);

	const updateScrollState = useCallback(() => {
		const el = scrollerRef.current;
		if (!el) return;
		const max = el.scrollWidth - el.clientWidth;
		setCanScrollLeft(el.scrollLeft > 2);
		setCanScrollRight(max - el.scrollLeft > 2);
	}, []);

	const scrollBy = useCallback((direction: -1 | 1) => {
		const el = scrollerRef.current;
		if (!el) return;
		el.scrollBy({ left: direction * SCROLL_STEP, behavior: 'smooth' });
	}, []);

	const scrollSelectedIntoView = useCallback(() => {
		const el = scrollerRef.current;
		if (!el) return;
		const selected = el.querySelector<HTMLElement>('[aria-selected="true"], [data-active]');
		if (!selected) return;
		const left = selected.offsetLeft;
		const right = left + selected.offsetWidth;
		const viewLeft = el.scrollLeft;
		const viewRight = viewLeft + el.clientWidth;
		const pad = 12;
		if (left < viewLeft + pad) {
			el.scrollTo({ left: Math.max(0, left - pad), behavior: 'smooth' });
		} else if (right > viewRight - pad) {
			el.scrollTo({ left: right - el.clientWidth + pad, behavior: 'smooth' });
		}
	}, []);

	useEffect(() => {
		const el = scrollerRef.current;
		if (!el) return;

		updateScrollState();
		const onScroll = () => updateScrollState();
		el.addEventListener('scroll', onScroll, { passive: true });

		const resizeObserver = new ResizeObserver(() => updateScrollState());
		resizeObserver.observe(el);
		if (el.firstElementChild) resizeObserver.observe(el.firstElementChild);

		const mutationObserver = new MutationObserver(() => {
			updateScrollState();
			scrollSelectedIntoView();
		});
		mutationObserver.observe(el, { attributes: true, attributeFilter: ['aria-selected'], subtree: true, childList: true });

		return () => {
			el.removeEventListener('scroll', onScroll);
			resizeObserver.disconnect();
			mutationObserver.disconnect();
		};
	}, [scrollSelectedIntoView, updateScrollState]);

	const overflow = canScrollLeft || canScrollRight;

	const navButton = (side: 'left' | 'right') => {
		const enabled = side === 'left' ? canScrollLeft : canScrollRight;
		return (
			<IconButton
				aria-label={side === 'left' ? 'Scroll tabs left' : 'Scroll tabs right'}
				icon={side === 'left' ? <ChevronLeftIcon boxSize={4} /> : <ChevronRightIcon boxSize={4} />}
				size="sm"
				h="36px"
				minW="36px"
				borderRadius="10px"
				variant="ghost"
				bg="white"
				color="slate.700"
				border="1px solid"
				borderColor="slate.200"
				boxShadow="sm"
				isDisabled={!enabled}
				opacity={enabled ? 1 : 0.35}
				_hover={{ bg: 'white', color: 'brand.600' }}
				_disabled={{ opacity: 0.35, cursor: 'default' }}
				flexShrink={0}
				onClick={() => scrollBy(side === 'left' ? -1 : 1)}
			/>
		);
	};

	return (
		<HStack
			spacing={1}
			w="100%"
			maxW="100%"
			p={1}
			bg="slate.100"
			borderRadius="14px"
			align="center"
			{...trackProps}
		>
			{overflow ? navButton('left') : null}

			<Box
				ref={scrollerRef}
				flex="1"
				minW={0}
				overflowX="auto"
				overflowY="hidden"
				sx={{
					scrollbarWidth: 'none',
					msOverflowStyle: 'none',
					'&::-webkit-scrollbar': { display: 'none' },
					scrollBehavior: 'smooth',
				}}
			>
				{children}
			</Box>

			{overflow ? navButton('right') : null}
		</HStack>
	);
}

export default ScrollableNav;
